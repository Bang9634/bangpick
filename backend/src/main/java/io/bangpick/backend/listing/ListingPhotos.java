package io.bangpick.backend.listing;

import static org.springframework.http.HttpStatus.BAD_REQUEST;
import static org.springframework.http.HttpStatus.CONFLICT;
import static org.springframework.http.HttpStatus.NOT_FOUND;
import static org.springframework.http.HttpStatus.SERVICE_UNAVAILABLE;

import io.bangpick.backend.media.ListingMedia;
import io.bangpick.backend.media.MediaTransfer;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.server.ResponseStatusException;

/**
 * 매물 사진(결정 0011). 상태 확인과 행 변경은 매물 행을 잠근 짧은 트랜잭션에서 하고, 스토리지 호출은
 * 잠금 밖에서 한다. 스토리지와 DB가 어긋날 수 있는 지점마다 다시 시도해도 같은 결과가 되도록 순서를 둔다.
 */
class ListingPhotos {
    static final int MAX_PHOTOS = 10;
    static final long MAX_BYTES = 5L * 1024 * 1024;
    private static final Map<String, String> EXTENSIONS = Map.of("image/jpeg", "jpg", "image/webp", "webp");
    private static final Logger log = LoggerFactory.getLogger(ListingPhotos.class);

    /** 사진과, READY일 때 발급한 읽기 전송 정보. */
    record PhotoView(ListingPhoto photo, MediaTransfer transfer) {}
    record Started(UUID photoId, MediaTransfer transfer) {}
    record PublicPhoto(UUID photoId, MediaTransfer transfer) {}

    private final Listings listings;
    private final ListingPhotoRepository photos;
    private final ObjectProvider<ListingMedia> media;
    private final TransactionTemplate tx;

    ListingPhotos(Listings listings, ListingPhotoRepository photos, ObjectProvider<ListingMedia> media,
                  TransactionTemplate tx) {
        this.listings = listings;
        this.photos = photos;
        this.media = media;
        this.tx = tx;
    }

    /** 숨긴 매물도 조회할 수 있다. READY 사진마다 5분 읽기 URL을 담는다. */
    List<PhotoView> list(UUID owner, UUID listingId) {
        ListingMedia files = requireMedia();
        List<ListingPhoto> rows = tx.execute(status -> {
            listings.lockOwned(owner, listingId);
            return photos.findByListing(listingId);
        });
        return rows.stream().map(photo -> view(files, photo)).toList();
    }

    Started start(UUID owner, UUID listingId, String contentType, Long sizeBytes) {
        String extension = contentType == null ? null : EXTENSIONS.get(contentType);
        if (extension == null) throw badRequest("Send image/jpeg or image/webp");
        if (sizeBytes == null || sizeBytes <= 0 || sizeBytes > MAX_BYTES) throw badRequest("A photo must be 1 byte to 5 MiB");
        ListingMedia files = requireMedia();
        UUID photoId = UUID.randomUUID();
        String key = "photos/" + listingId + "/" + photoId + "." + extension;
        tx.executeWithoutResult(status -> {
            listings.lockEditable(owner, listingId);
            if (photos.count(listingId) >= MAX_PHOTOS) throw conflict("A listing can have at most 10 photos");
            photos.insertUploading(photoId, listingId, key, contentType, sizeBytes, Instant.now());
        });
        ListingMedia.ResultLink upload;
        try {
            upload = files.grantUpload(key, sizeBytes);
        } catch (RuntimeException failure) {
            // 권한을 만들지 못했으면 빈 자리를 남기지 않는다.
            tx.executeWithoutResult(status -> photos.delete(photoId));
            throw failure;
        }
        // 권한을 만드는 사이 매물이 지워졌으면 권한을 회수하고 없는 매물로 응답한다.
        boolean saved = Boolean.TRUE.equals(tx.execute(status -> {
            try {
                listings.lockOwned(owner, listingId);
            } catch (ResponseStatusException gone) {
                return false;
            }
            photos.saveGrant(photoId, upload.grantId());
            return true;
        }));
        if (!saved) {
            files.revoke(upload);
            throw missing();
        }
        return new Started(photoId, upload.transfer());
    }

    /** 업로드 도중 매물이 숨겨져도 완료는 허용해 장수가 묶이지 않게 한다. */
    PhotoView complete(UUID owner, UUID listingId, UUID photoId) {
        ListingMedia files = requireMedia();
        ListingPhoto photo = tx.execute(status -> {
            listings.lockOwned(owner, listingId);
            return photos.find(listingId, photoId).orElseThrow(ListingPhotos::missing);
        });
        if (photo.status() == ListingPhoto.Status.READY) return view(files, photo);
        files.revokeGrant(photo.uploadGrantId());
        if (files.objectSize(photo.objectKey()) != photo.sizeBytes()) {
            throw conflict("The uploaded photo size does not match");
        }
        ListingPhoto ready = tx.execute(status -> {
            listings.lockOwned(owner, listingId);
            photos.find(listingId, photoId).orElseThrow(ListingPhotos::missing);
            photos.markReady(listingId, photoId);
            return photos.find(listingId, photoId).orElseThrow(ListingPhotos::missing);
        });
        return view(files, ready);
    }

    void reorder(UUID owner, UUID listingId, List<UUID> photoIds) {
        if (photoIds == null) throw badRequest("Send photoIds");
        tx.executeWithoutResult(status -> {
            listings.lockEditable(owner, listingId);
            List<UUID> ready = photos.findByListing(listingId).stream()
                    .filter(photo -> photo.status() == ListingPhoto.Status.READY).map(ListingPhoto::id).toList();
            if (photoIds.size() != ready.size() || !new HashSet<>(photoIds).equals(new HashSet<>(ready))) {
                throw badRequest("photoIds must list every ready photo once");
            }
            for (int i = 0; i < photoIds.size(); i++) photos.updateOrder(photoIds.get(i), i);
        });
    }

    /** 쓰기 권한 회수 → 객체 삭제 → 행 삭제 순서다. 객체 삭제가 실패하면 행이 남아 다시 지울 수 있다. */
    void delete(UUID owner, UUID listingId, UUID photoId) {
        ListingMedia files = requireMedia();
        ListingPhoto photo = tx.execute(status -> {
            listings.lockEditable(owner, listingId);
            return photos.find(listingId, photoId).orElseThrow(ListingPhotos::missing);
        });
        files.revokeGrant(photo.uploadGrantId());
        files.deleteObject(photo.objectKey());
        tx.executeWithoutResult(status -> {
            listings.lockOwned(owner, listingId);
            photos.delete(photoId);
            compact(listingId);
        });
    }

    /**
     * 매물을 먼저 DELETED로 표시한 뒤 사진을 정리한다. 정리에 실패한 사진은 남기고 기록만 한다.
     * 스토리지가 꺼져 있으면 정리하지 않는다.
     */
    void deleteListing(UUID owner, UUID listingId) {
        listings.markDeleted(owner, listingId);
        ListingMedia files = media.getIfAvailable();
        if (files == null) return;
        for (ListingPhoto photo : tx.execute(status -> photos.findByListing(listingId))) {
            try {
                files.revokeGrant(photo.uploadGrantId());
                files.deleteObject(photo.objectKey());
                tx.executeWithoutResult(status -> photos.delete(photo.id()));
            } catch (RuntimeException failure) {
                log.warn("Could not clean up photo {} of deleted listing {}", photo.id(), listingId);
            }
        }
    }

    /**
     * 공개 매물의 READY 사진마다 읽기 URL을 발급한 뒤 공개 상태를 다시 확인한다. 그사이 공개가 끝났으면
     * 모두 회수하고 404, 발급이 중간에 실패하면 회수하고 사진 없이 응답한다.
     */
    List<PublicPhoto> publicPhotos(UUID listingId) {
        ListingMedia files = media.getIfAvailable();
        if (files == null) return List.of();
        List<ListingPhoto> ready = photos.findByListing(listingId).stream()
                .filter(photo -> photo.status() == ListingPhoto.Status.READY).toList();
        List<ListingMedia.ResultLink> issued = new ArrayList<>();
        List<PublicPhoto> result = new ArrayList<>();
        try {
            for (ListingPhoto photo : ready) {
                var link = files.grantRead(photo.objectKey(), photo.sizeBytes());
                issued.add(link);
                result.add(new PublicPhoto(photo.id(), link.transfer()));
            }
        } catch (RuntimeException failure) {
            revokeAll(files, issued);
            return List.of();
        }
        if (!listings.isPublished(listingId)) {
            revokeAll(files, issued);
            throw missing();
        }
        return result;
    }

    private static void revokeAll(ListingMedia files, List<ListingMedia.ResultLink> links) {
        for (var link : links) {
            try {
                files.revoke(link);
            } catch (RuntimeException ignored) {
                // 회수 실패는 URL 만료(5분)로 끝난다. 다른 URL의 회수는 계속한다.
            }
        }
    }

    private void compact(UUID listingId) {
        int position = 0;
        for (ListingPhoto photo : photos.findByListing(listingId)) {
            if (photo.status() == ListingPhoto.Status.READY) photos.updateOrder(photo.id(), position++);
        }
    }

    private static PhotoView view(ListingMedia files, ListingPhoto photo) {
        if (photo.status() != ListingPhoto.Status.READY) return new PhotoView(photo, null);
        return new PhotoView(photo, files.grantRead(photo.objectKey(), photo.sizeBytes()).transfer());
    }

    private ListingMedia requireMedia() {
        ListingMedia files = media.getIfAvailable();
        if (files == null) throw new ResponseStatusException(SERVICE_UNAVAILABLE, "Storage is not configured");
        return files;
    }

    private static ResponseStatusException missing() { return new ResponseStatusException(NOT_FOUND, "Photo not found"); }
    private static ResponseStatusException conflict(String reason) { return new ResponseStatusException(CONFLICT, reason); }
    private static ResponseStatusException badRequest(String reason) { return new ResponseStatusException(BAD_REQUEST, reason); }
}
