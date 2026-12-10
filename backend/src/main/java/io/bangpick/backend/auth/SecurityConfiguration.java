package io.bangpick.backend.auth;

import static org.springframework.security.web.servlet.util.matcher.PathPatternRequestMatcher.withDefaults;

import jakarta.servlet.DispatcherType;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.security.authorization.AuthorizationDecision;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.oauth2.client.oidc.userinfo.OidcUserService;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.HttpStatusEntryPoint;
import org.springframework.security.web.authentication.logout.HttpStatusReturningLogoutSuccessHandler;
import org.springframework.security.web.header.writers.ReferrerPolicyHeaderWriter.ReferrerPolicy;
import org.springframework.security.web.servlet.util.matcher.PathPatternRequestMatcher;

@Configuration(proxyBeanMethods = false)
@EnableConfigurationProperties(GoogleLoginConfiguration.Settings.class)
class SecurityConfiguration {
    private static final PathPatternRequestMatcher.Builder PATHS = withDefaults();
    private static final PathPatternRequestMatcher[] BROWSER_MEDIA = {
        PATHS.matcher(HttpMethod.POST, "/media/jobs"),
        PATHS.matcher(HttpMethod.GET, "/media/jobs/*"),
        PATHS.matcher(HttpMethod.POST, "/media/jobs/*/input-complete"),
        PATHS.matcher(HttpMethod.POST, "/media/jobs/*/preview")
    };
    // 방문자 API는 로그인 없이 공개 매물만 다룬다. 투어 URL 발급은 회원과 무관한 읽기 권한이라 CSRF에서 제외한다.
    private static final PathPatternRequestMatcher[] PUBLIC_LISTINGS = {
        PATHS.matcher(HttpMethod.GET, "/public/listings"),
        PATHS.matcher(HttpMethod.GET, "/public/listings/*"),
        PATHS.matcher(HttpMethod.POST, "/public/listings/*/tour")
    };
    private static final PathPatternRequestMatcher PUBLIC_TOUR = PATHS.matcher(HttpMethod.POST, "/public/listings/*/tour");
    private static final PathPatternRequestMatcher[] WORKER_MEDIA = {
        PATHS.matcher(HttpMethod.POST, "/internal/media/jobs/claim-next"),
        PATHS.matcher(HttpMethod.POST, "/internal/media/jobs/*/claim"),
        PATHS.matcher(HttpMethod.POST, "/internal/media/jobs/*/input-failed"),
        PATHS.matcher(HttpMethod.POST, "/internal/media/jobs/*/processing-failed"),
        PATHS.matcher(HttpMethod.POST, "/internal/media/jobs/*/recover-expired"),
        PATHS.matcher(HttpMethod.POST, "/internal/media/jobs/*/heartbeat"),
        PATHS.matcher(HttpMethod.POST, "/internal/media/jobs/*/result-upload"),
        PATHS.matcher(HttpMethod.POST, "/internal/media/jobs/*/result-complete"),
        PATHS.matcher(HttpMethod.POST, "/internal/media/jobs/*/collision-upload"),
        PATHS.matcher(HttpMethod.POST, "/internal/media/jobs/*/metadata-upload")
    };

    @Bean
    SecurityFilterChain webSecurity(HttpSecurity http, GoogleLoginConfiguration.Settings settings,
                                    MemberRepository members) throws Exception {
        http.authorizeHttpRequests(routes -> {
            routes.dispatcherTypeMatchers(DispatcherType.ERROR).permitAll()
                    .requestMatchers(HttpMethod.GET, "/auth/options", "/actuator/health",
                            "/actuator/health/liveness", "/actuator/health/readiness").permitAll()
                    // Internal routes authenticate Worker or recovery tokens in MediaController.
                    .requestMatchers(WORKER_MEDIA).permitAll();
            if (settings.enabled()) {
                routes.requestMatchers(HttpMethod.GET, GoogleLoginConfiguration.LOGIN_PATH,
                                GoogleLoginConfiguration.CALLBACK_PATH).permitAll()
                        .requestMatchers("/admin/**").access((authentication, request) ->
                                new AuthorizationDecision(authentication.get().getPrincipal() instanceof MemberPrincipal member
                                        && members.findById(member.memberId())
                                                .filter(existing -> existing.role() == MemberRepository.Role.ADMIN).isPresent()))
                        .requestMatchers("/me", "/auth/csrf").authenticated()
                        .requestMatchers(BROWSER_MEDIA).authenticated()
                        // 매물은 회원이 소유하므로 로그인을 켠 환경에서만 연다.
                        .requestMatchers("/listings", "/listings/**").authenticated()
                        .requestMatchers(PUBLIC_LISTINGS).permitAll();
            } else {
                // The existing bearer-token flow remains available for local OCI transfer development.
                routes.requestMatchers(BROWSER_MEDIA).permitAll();
            }
            routes.anyRequest().denyAll();
        });
        http.csrf(csrf -> {
            csrf.ignoringRequestMatchers(WORKER_MEDIA);
            if (!settings.enabled()) {
                csrf.ignoringRequestMatchers(BROWSER_MEDIA);
            } else {
                csrf.ignoringRequestMatchers(PUBLIC_TOUR);
            }
        });
        http.exceptionHandling(errors -> errors.authenticationEntryPoint(new HttpStatusEntryPoint(HttpStatus.UNAUTHORIZED)))
                .headers(headers -> headers.referrerPolicy(referrer -> referrer.policy(ReferrerPolicy.NO_REFERRER)))
                .requestCache(cache -> cache.disable())
                .logout(logout -> logout.logoutUrl("/auth/logout").deleteCookies("JSESSIONID")
                        .logoutSuccessHandler(new HttpStatusReturningLogoutSuccessHandler(HttpStatus.NO_CONTENT)));

        if (settings.enabled()) {
            var oidc = new OidcUserService();
            String home = settings.origin().toString();
            http.oauth2Login(login -> login.defaultSuccessUrl(home, true)
                    .failureUrl(home + "?login=failed")
                    .userInfoEndpoint(info -> info.oidcUserService(request -> {
                        var user = oidc.loadUser(request);
                        var member = members.findOrCreate(request.getClientRegistration().getRegistrationId(), user.getSubject());
                        return new MemberPrincipal(member.id(), user);
                    })));
        }
        return http.build();
    }
}
