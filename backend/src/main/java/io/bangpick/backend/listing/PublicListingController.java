package io.bangpick.backend.listing;

import com.fasterxml.jackson.annotation.JsonUnwrapped;
import java.math.BigDecimal;
import java.time.LocalDate;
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
    /** 지도 목록. 거래 조건 요약만 담고 상세 항목·사진은 상세 응답에만 둔다. 가격은 거래 유형에 맞는 것만 담는다. */
    record PublicListing(UUID listingId, String title, String regionName, BigDecimal approxLatitude,
                         BigDecimal approxLongitude, Listing.PropertyType propertyType,
                         Listing.TransactionType transactionType, Listing.RoomStructure roomStructure,
                         Integer roomCount, Long salePriceWon, Long depositWon, Long monthlyRentWon,
                         BigDecimal areaM2) {
        static PublicListing of(Listing l) {
            Listing.Details d = l.details();
            return new PublicListing(l.id(), l.title(), l.regionName(), l.approxLatitude(), l.approxLongitude(),
                    d.propertyType(), d.transactionType(), d.roomStructure(), d.roomCount(), d.publicSalePrice(),
                    d.publicDeposit(), d.publicMonthlyRent(), d.areaM2());
        }
    }

    /**
     * 상세. 상세 주소·건물명·정확한 좌표는 넣지 않는다. 사용승인일은 지역명·층수와 함께 건물을 특정할 수 있어
     * 연도만 공개한다.
     */
    record PublicListingDetail(@JsonUnwrapped PublicListing summary, String description, Long maintenanceFeeWon,
                               List<String> maintenanceIncluded, BigDecimal supplyAreaM2, Integer floor,
                               Integer totalFloors, Integer bathroomCount, Listing.Direction direction,
                               Listing.DirectionBasis directionBasis, Integer approvalYear, Boolean parkingAvailable,
                               Listing.HeatingType heatingType, Listing.MoveInType moveInType, LocalDate moveInDate,
                               Integer minContractMonths, Boolean petsAllowed, Boolean moveInRegistration,
                               Boolean jeonseLoanAvailable, List<String> options,
                               List<ListingPhotos.PublicPhoto> photos) {
        static PublicListingDetail of(Listing l, List<ListingPhotos.PublicPhoto> photos) {
            Listing.Details d = l.details();
            return new PublicListingDetail(PublicListing.of(l), l.description(), d.maintenanceFeeWon(),
                    d.maintenanceIncluded(), d.supplyAreaM2(), d.floor(), d.totalFloors(), d.bathroomCount(),
                    d.direction(), d.directionBasis(), d.approvalDate() == null ? null : d.approvalDate().getYear(),
                    d.parkingAvailable(), d.heatingType(), d.moveInType(), d.moveInDate(), d.minContractMonths(),
                    d.petsAllowed(), d.moveInRegistration(), d.jeonseLoanAvailable(), d.options(), photos);
        }
    }

    private final Listings listings;
    private final ListingPhotos photos;

    PublicListingController(Listings listings, ListingPhotos photos) {
        this.listings = listings;
        this.photos = photos;
    }

    @GetMapping("/public/listings")
    ResponseEntity<List<PublicListing>> area(@RequestParam(required = false) String bbox) {
        return ListingController.noStore(listings.publicArea(bbox).stream().map(PublicListing::of).toList());
    }

    @GetMapping("/public/listings/{listingId}")
    ResponseEntity<PublicListingDetail> detail(@PathVariable UUID listingId) {
        Listing listing = listings.publicDetail(listingId);
        return ListingController.noStore(PublicListingDetail.of(listing, photos.publicPhotos(listing.id())));
    }

    @PostMapping("/public/listings/{listingId}/tour")
    ResponseEntity<Listings.PublicTour> tour(@PathVariable UUID listingId) {
        return ListingController.noStore(listings.openTour(listingId));
    }
}
