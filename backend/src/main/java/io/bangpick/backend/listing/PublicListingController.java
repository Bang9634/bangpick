package io.bangpick.backend.listing;

import com.fasterxml.jackson.annotation.JsonUnwrapped;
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
    /** 지도 목록. 거래 조건 요약만 담고 상세 항목·사진은 상세 응답에만 둔다. */
    record PublicListing(UUID listingId, String title, String regionName, BigDecimal approxLatitude,
                         BigDecimal approxLongitude, Listing.PropertyType propertyType,
                         Listing.TransactionType transactionType, Listing.RoomStructure roomStructure,
                         Long salePriceWon, Long depositWon, Long monthlyRentWon, BigDecimal areaM2) {
        static PublicListing of(Listing l) {
            Listing.Details d = l.details();
            return new PublicListing(l.id(), l.title(), l.regionName(), l.approxLatitude(), l.approxLongitude(),
                    d.propertyType(), d.transactionType(), d.roomStructure(), d.salePriceWon(), d.depositWon(),
                    d.monthlyRentWon(), d.areaM2());
        }
    }
    /** 상세. 상세 항목은 펼쳐서 내보내며 상세 주소·건물명·정확한 좌표는 넣지 않는다. */
    record PublicListingDetail(UUID listingId, String title, String regionName, BigDecimal approxLatitude,
                               BigDecimal approxLongitude, String description, @JsonUnwrapped Listing.Details details) {
        static PublicListingDetail of(Listing l) {
            return new PublicListingDetail(l.id(), l.title(), l.regionName(), l.approxLatitude(), l.approxLongitude(),
                    l.description(), l.details());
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
