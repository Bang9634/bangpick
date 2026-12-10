package io.bangpick.backend.listing;

import static org.springframework.http.HttpStatus.UNAUTHORIZED;

import com.fasterxml.jackson.annotation.JsonUnwrapped;
import io.bangpick.backend.auth.MemberPrincipal;
import io.bangpick.backend.media.ListingMedia;
import io.bangpick.backend.media.MediaTransfer;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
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
                        String hiddenReason, Instant hiddenAt, Instant createdAt, Instant updatedAt) {
        /** 숨김 사유·시각은 담고 숨긴 관리자 ID는 담지 않는다. */
        static OwnerListing of(Listing l) {
            Listing.Hidden h = l.hidden();
            return new OwnerListing(l.id(), l.status(), l.title(), l.description(), l.address(), l.addressDetail(),
                    l.buildingName(), l.regionName(), l.latitude(), l.longitude(), l.details(), l.publishedTourId(),
                    h == null ? null : h.reason(), h == null ? null : h.at(), l.createdAt(), l.updatedAt());
        }
    }
    record TourView(UUID tourId, UUID jobId, ListingTour.ReviewStatus reviewStatus, Instant createdAt,
                    Instant reviewedAt, Instant approvedAt, boolean published) {
        static TourView of(ListingTour t, UUID publishedTourId) {
            return new TourView(t.id(), t.jobId(), t.reviewStatus(), t.createdAt(), t.reviewedAt(), t.approvedAt(),
                    t.id().equals(publishedTourId));
        }
    }
    record PhotoRequest(String contentType, Long sizeBytes) {}
    record OrderRequest(List<UUID> photoIds) {}
    /** 저장 키와 쓰기 권한 ID는 내보내지 않는다. transfer는 READY일 때만 있는 5분 읽기 URL이다. */
    record OwnerPhoto(UUID photoId, ListingPhoto.Status status, String contentType, long sizeBytes, Integer position,
                      Instant createdAt, MediaTransfer transfer) {
        static OwnerPhoto of(ListingPhotos.PhotoView view) {
            ListingPhoto p = view.photo();
            return new OwnerPhoto(p.id(), p.status(), p.contentType(), p.sizeBytes(), p.position(), p.createdAt(),
                    view.transfer());
        }
    }
    /**
     * 관리자 응답. 상세 주소·건물명·정확한 좌표는 넣지 않는다. 가격은 방문자처럼 거래 유형에 맞는 것만 담는다.
     * ownerId·hiddenBy는 내부 회원 ID다(회원 이름·이메일은 저장하지 않는다).
     */
    record AdminListing(UUID listingId, Listing.Status status, UUID ownerId, String title, String regionName,
                        Listing.PropertyType propertyType, Listing.TransactionType transactionType,
                        Long salePriceWon, Long depositWon, Long monthlyRentWon, BigDecimal areaM2,
                        String hiddenReason, UUID hiddenBy, Instant hiddenAt,
                        Instant createdAt, Instant updatedAt) {
        static AdminListing of(Listing l) {
            Listing.Details d = l.details();
            Listing.Hidden h = l.hidden();
            return new AdminListing(l.id(), l.status(), l.ownerId(), l.title(), l.regionName(), d.propertyType(),
                    d.transactionType(), d.publicSalePrice(), d.publicDeposit(), d.publicMonthlyRent(), d.areaM2(),
                    h == null ? null : h.reason(), h == null ? null : h.by(),
                    h == null ? null : h.at(), l.createdAt(), l.updatedAt());
        }
    }

    private final Listings listings;
    private final ListingPhotos photos;

    ListingController(Listings listings, ListingPhotos photos) {
        this.listings = listings;
        this.photos = photos;
    }

    @DeleteMapping("/listings/{listingId}")
    ResponseEntity<Void> delete(@AuthenticationPrincipal MemberPrincipal principal, @PathVariable UUID listingId) {
        photos.deleteListing(member(principal), listingId);
        return ResponseEntity.noContent().cacheControl(CacheControl.noStore()).build();
    }

    @GetMapping("/listings/{listingId}/photos")
    ResponseEntity<List<OwnerPhoto>> photos(@AuthenticationPrincipal MemberPrincipal principal,
                                            @PathVariable UUID listingId) {
        return noStore(photos.list(member(principal), listingId).stream().map(OwnerPhoto::of).toList());
    }

    @PostMapping("/listings/{listingId}/photos")
    ResponseEntity<ListingPhotos.Started> startPhoto(@AuthenticationPrincipal MemberPrincipal principal,
                                                     @PathVariable UUID listingId, @RequestBody PhotoRequest request) {
        return noStore(photos.start(member(principal), listingId, request.contentType(), request.sizeBytes()));
    }

    @PostMapping("/listings/{listingId}/photos/{photoId}/complete")
    ResponseEntity<OwnerPhoto> completePhoto(@AuthenticationPrincipal MemberPrincipal principal,
                                             @PathVariable UUID listingId, @PathVariable UUID photoId) {
        return noStore(OwnerPhoto.of(photos.complete(member(principal), listingId, photoId)));
    }

    @PutMapping("/listings/{listingId}/photos/order")
    ResponseEntity<Void> reorderPhotos(@AuthenticationPrincipal MemberPrincipal principal,
                                       @PathVariable UUID listingId, @RequestBody OrderRequest request) {
        photos.reorder(member(principal), listingId, request.photoIds());
        return ResponseEntity.noContent().cacheControl(CacheControl.noStore()).build();
    }

    @DeleteMapping("/listings/{listingId}/photos/{photoId}")
    ResponseEntity<Void> deletePhoto(@AuthenticationPrincipal MemberPrincipal principal,
                                     @PathVariable UUID listingId, @PathVariable UUID photoId) {
        photos.delete(member(principal), listingId, photoId);
        return ResponseEntity.noContent().cacheControl(CacheControl.noStore()).build();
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

    record AdminPage(List<AdminListing> items, boolean hasMore) {}

    @GetMapping("/admin/listings")
    ResponseEntity<AdminPage> adminList(@RequestParam(required = false) String status) {
        var page = listings.adminList(status);
        return noStore(new AdminPage(page.items().stream().map(AdminListing::of).toList(), page.hasMore()));
    }

    @PostMapping("/admin/listings/{listingId}/hide")
    ResponseEntity<AdminListing> hide(@AuthenticationPrincipal MemberPrincipal principal,
                                      @PathVariable UUID listingId, @RequestBody JsonNode body) {
        // 숫자·불리언을 문자열로 바꿔 받지 않도록 문자열만 사유로 인정한다.
        JsonNode reason = body == null ? null : body.get("reason");
        String text = reason != null && reason.isString() ? reason.asString() : null;
        return noStore(AdminListing.of(listings.hide(listingId, member(principal), text)));
    }

    @PostMapping("/admin/listings/{listingId}/unhide")
    ResponseEntity<AdminListing> unhide(@PathVariable UUID listingId) {
        return noStore(AdminListing.of(listings.unhide(listingId)));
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
