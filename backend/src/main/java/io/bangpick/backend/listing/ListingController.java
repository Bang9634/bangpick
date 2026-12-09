package io.bangpick.backend.listing;

import static org.springframework.http.HttpStatus.UNAUTHORIZED;

import com.fasterxml.jackson.annotation.JsonUnwrapped;
import io.bangpick.backend.auth.MemberPrincipal;
import io.bangpick.backend.media.ListingMedia;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;

/** 등록자와 관리자의 매물 API. 관리자 경로의 역할 확인은 보안 설정의 /admin/** 규칙이 맡는다. */
@RestController
@ConditionalOnProperty(name = "bangpick.auth.enabled", havingValue = "true")
class ListingController {
    record CreateRequest(String title) {}
    record PublishRequest(UUID tourId) {}
    /** 상세 주소·건물명·정확한 좌표는 소유자 본인 응답에만 담는다. 거래 조건과 상세 항목은 펼쳐서 내보낸다. */
    record OwnerListing(UUID listingId, Listing.Status status, String title, String description, String address,
                        String addressDetail, String buildingName, String regionName, BigDecimal latitude,
                        BigDecimal longitude, @JsonUnwrapped Listing.Details details, UUID publishedTourId,
                        Instant createdAt, Instant updatedAt) {
        static OwnerListing of(Listing l) {
            return new OwnerListing(l.id(), l.status(), l.title(), l.description(), l.address(), l.addressDetail(),
                    l.buildingName(), l.regionName(), l.latitude(), l.longitude(), l.details(), l.publishedTourId(),
                    l.createdAt(), l.updatedAt());
        }
    }
    record TourView(UUID tourId, UUID jobId, ListingTour.ReviewStatus reviewStatus, Instant createdAt,
                    Instant reviewedAt, Instant approvedAt, boolean published) {
        static TourView of(ListingTour t, UUID publishedTourId) {
            return new TourView(t.id(), t.jobId(), t.reviewStatus(), t.createdAt(), t.reviewedAt(), t.approvedAt(),
                    t.id().equals(publishedTourId));
        }
    }
    /** 관리자에게는 상태만 돌려준다. 관리자 응답에도 위치 정보를 넣지 않는다. */
    record AdminListing(UUID listingId, Listing.Status status) {}

    private final Listings listings;

    ListingController(Listings listings) {
        this.listings = listings;
    }

    @PostMapping("/listings")
    ResponseEntity<OwnerListing> create(@AuthenticationPrincipal MemberPrincipal principal,
                                        @RequestBody CreateRequest request) {
        return noStore(OwnerListing.of(listings.create(member(principal), request.title())));
    }

    @GetMapping("/listings/mine")
    ResponseEntity<List<OwnerListing>> mine(@AuthenticationPrincipal MemberPrincipal principal) {
        return noStore(listings.mine(member(principal)).stream().map(OwnerListing::of).toList());
    }

    @GetMapping("/listings/{listingId}")
    ResponseEntity<OwnerListing> get(@AuthenticationPrincipal MemberPrincipal principal, @PathVariable UUID listingId) {
        return noStore(OwnerListing.of(listings.owned(member(principal), listingId)));
    }

    @PatchMapping("/listings/{listingId}")
    ResponseEntity<OwnerListing> patch(@AuthenticationPrincipal MemberPrincipal principal,
                                       @PathVariable UUID listingId, @RequestBody JsonNode body) {
        return noStore(OwnerListing.of(listings.patch(member(principal), listingId, body)));
    }

    @GetMapping("/listings/{listingId}/jobs")
    ResponseEntity<List<ListingMedia.JobSummary>> jobs(@AuthenticationPrincipal MemberPrincipal principal,
                                                       @PathVariable UUID listingId) {
        return noStore(listings.jobs(member(principal), listingId));
    }

    @GetMapping("/listings/{listingId}/tours")
    ResponseEntity<List<TourView>> tours(@AuthenticationPrincipal MemberPrincipal principal,
                                         @PathVariable UUID listingId) {
        var result = listings.tours(member(principal), listingId);
        return noStore(result.tours().stream().map(t -> TourView.of(t, result.publishedTourId())).toList());
    }

    @PostMapping("/listings/{listingId}/tours/{tourId}/approve")
    ResponseEntity<TourView> approve(@AuthenticationPrincipal MemberPrincipal principal,
                                     @PathVariable UUID listingId, @PathVariable UUID tourId) {
        var result = listings.approve(member(principal), listingId, tourId);
        return noStore(TourView.of(result.tour(), result.publishedTourId()));
    }

    @PostMapping("/listings/{listingId}/tours/{tourId}/reject")
    ResponseEntity<TourView> reject(@AuthenticationPrincipal MemberPrincipal principal,
                                    @PathVariable UUID listingId, @PathVariable UUID tourId) {
        var result = listings.reject(member(principal), listingId, tourId);
        return noStore(TourView.of(result.tour(), result.publishedTourId()));
    }

    @PostMapping("/listings/{listingId}/publish")
    ResponseEntity<OwnerListing> publish(@AuthenticationPrincipal MemberPrincipal principal,
                                         @PathVariable UUID listingId, @RequestBody PublishRequest request) {
        return noStore(OwnerListing.of(listings.publish(member(principal), listingId, request.tourId())));
    }

    @PostMapping("/listings/{listingId}/unpublish")
    ResponseEntity<OwnerListing> unpublish(@AuthenticationPrincipal MemberPrincipal principal,
                                           @PathVariable UUID listingId) {
        return noStore(OwnerListing.of(listings.unpublish(member(principal), listingId)));
    }

    @PostMapping("/admin/listings/{listingId}/hide")
    ResponseEntity<AdminListing> hide(@PathVariable UUID listingId) {
        var listing = listings.hide(listingId);
        return noStore(new AdminListing(listing.id(), listing.status()));
    }

    @PostMapping("/admin/listings/{listingId}/unhide")
    ResponseEntity<AdminListing> unhide(@PathVariable UUID listingId) {
        var listing = listings.unhide(listingId);
        return noStore(new AdminListing(listing.id(), listing.status()));
    }

    private static UUID member(MemberPrincipal principal) {
        if (principal == null) throw new ResponseStatusException(UNAUTHORIZED);
        return principal.memberId();
    }

    static <T> ResponseEntity<T> noStore(T body) {
        // 숨김·공개 해제 뒤 공유 캐시에 매물 정보나 임시 URL이 남지 않게 한다.
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(body);
    }
}
