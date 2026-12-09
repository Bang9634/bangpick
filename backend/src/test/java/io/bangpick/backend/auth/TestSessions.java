package io.bangpick.backend.auth;

import static org.springframework.security.web.context.HttpSessionSecurityContextRepository.SPRING_SECURITY_CONTEXT_KEY;

import java.util.List;
import java.util.UUID;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextImpl;
import org.springframework.security.oauth2.client.authentication.OAuth2AuthenticationToken;
import org.springframework.security.oauth2.core.oidc.OidcIdToken;
import org.springframework.security.oauth2.core.oidc.user.DefaultOidcUser;

/** 다른 패키지의 통합 테스트가 회원 세션을 만들 때 쓴다. */
public final class TestSessions {
    private TestSessions() {}

    public static MockHttpSession member(UUID memberId) {
        var token = OidcIdToken.withTokenValue("test-id-token").subject("test-session-subject")
                .claim("name", "Test Member").build();
        var user = new DefaultOidcUser(List.of(new SimpleGrantedAuthority("OIDC_USER")), token);
        var principal = new MemberPrincipal(memberId, user);
        var authentication = new OAuth2AuthenticationToken(principal, principal.getAuthorities(), "google");
        var session = new MockHttpSession();
        session.setAttribute(SPRING_SECURITY_CONTEXT_KEY, new SecurityContextImpl(authentication));
        return session;
    }
}
