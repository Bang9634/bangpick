package io.bangpick.backend.listing;

import io.bangpick.backend.media.ListingLink;
import io.bangpick.backend.media.ListingMedia;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 매물은 회원이 소유하므로 Google 로그인을 켠 환경에서만 제공한다. 개발 토큰 모드의 작업 소유자는
 * 회원이 아니다. 스토리지가 꺼져 있으면 작업 목록과 방문자 투어 URL만 503을 반환한다.
 */
@Configuration(proxyBeanMethods = false)
@ConditionalOnProperty(name = "bangpick.auth.enabled", havingValue = "true")
class ListingConfiguration {
    @Bean
    ListingRepository listingRepository(JdbcTemplate jdbc) {
        return new ListingRepository(jdbc);
    }

    @Bean
    Listings listings(ListingRepository repository, ObjectProvider<ListingMedia> media) {
        return new Listings(repository, media);
    }

    @Bean
    ListingPhotos listingPhotos(Listings listings, JdbcTemplate jdbc, ObjectProvider<ListingMedia> media,
                                PlatformTransactionManager transactions) {
        return new ListingPhotos(listings, new ListingPhotoRepository(jdbc), media, new TransactionTemplate(transactions));
    }

    @Bean
    ListingLink listingLink(Listings listings) {
        return new ListingUploads(listings);
    }
}
