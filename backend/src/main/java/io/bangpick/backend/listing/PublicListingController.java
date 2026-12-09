package io.bangpick.backend.listing;

import java.math.BigDecimal;
import java.util.List;
import java.util.UUID;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** 로그인 없는 방문자 API. 공개 매물만 다루고 상세 주소·정확한 좌표·작업 ID·저장 키를 내보내지 않는다. */
@RestController
@ConditionalOnProperty(name = "bangpick.auth.enabled", havingValue = "true")
class PublicListingController {
    record PublicListing(UUID listingId, String title, String regionName, BigDecimal approxLatitude,
                         BigDecimal approxLongitude, Long depositWon, Long monthlyRentWon, BigDecimal areaM2,
                         Listing.RoomType roomType) {
        static PublicListing of(Listing l) {
            return new PublicListing(l.id(), l.title(), l.regionName(), l.approxLatitude(), l.approxLongitude(),
                    l.depositWon(), l.monthlyRentWon(), l.areaM2(), l.roomType());
        }
    }
    record PublicListingDetail(UUID listingId, String title, String regionName, BigDecimal approxLatitude,
                               BigDecimal approxLongitude, Long depositWon, Long monthlyRentWon, BigDecimal areaM2,
                               Listing.RoomType roomType, String description) {
        static PublicListingDetail of(Listing l) {
            return new PublicListingDetail(l.id(), l.title(), l.regionName(), l.approxLatitude(),
                    l.approxLongitude(), l.depositWon(), l.monthlyRentWon(), l.areaM2(), l.roomType(), l.description());
        }
    }

    private final Listings listings;

    PublicListingController(Listings listings) {
        this.listings = listings;
    }

    @GetMapping("/public/listings")
    ResponseEntity<List<PublicListing>> area(@RequestParam(required = false) String bbox) {
        return ListingController.noStore(listings.publicArea(bbox).stream().map(PublicListing::of).toList());
    }

    @GetMapping("/public/listings/{listingId}")
    ResponseEntity<PublicListingDetail> detail(@PathVariable UUID listingId) {
        return ListingController.noStore(PublicListingDetail.of(listings.publicDetail(listingId)));
    }

    @PostMapping("/public/listings/{listingId}/tour")
    ResponseEntity<Listings.PublicTour> tour(@PathVariable UUID listingId) {
        return ListingController.noStore(listings.openTour(listingId));
    }
}
