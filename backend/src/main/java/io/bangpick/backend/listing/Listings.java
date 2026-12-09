package io.bangpick.backend.listing;

import static org.springframework.http.HttpStatus.BAD_REQUEST;
import static org.springframework.http.HttpStatus.CONFLICT;
import static org.springframework.http.HttpStatus.NOT_FOUND;
import static org.springframework.http.HttpStatus.SERVICE_UNAVAILABLE;

import io.bangpick.backend.listing.Listing.RoomType;
import io.bangpick.backend.listing.Listing.Status;
import io.bangpick.backend.listing.ListingTour.ReviewStatus;
import io.bangpick.backend.media.ListingMedia;
import io.bangpick.backend.media.MediaTransfer;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;

/**
 * 매물·투어 버전의 상태 전환. 상태를 바꾸는 메서드는 매물 행을 먼저 잠그고 조건을 확인한다.
 * 불변 조건: PUBLISHED이면 publishedTourId가 같은 매물의 APPROVED 버전이고, DRAFT·HIDDEN이면 null이다.
 */
class Listings {
    static final int MAX_PUBLIC_RESULTS = 200;
    private static final BigDecimal CELL_CENTER = new BigDecimal("0.005");
    private static final BigDecimal MAX_AREA = new BigDecimal("99999.99");
    private static final java.util.regex.Pattern PLAIN_COORDINATE = java.util.regex.Pattern.compile("\\s*[+-]?\\d{1,3}(\\.\\d{1,12})?\\s*");
    private static final Set<String> EDITABLE = Set.of("title", "description", "address", "regionName", "latitude",
            "longitude", "depositWon", "monthlyRentWon", "areaM2", "roomType");

    record PublicTour(UUID tourId, MediaTransfer transfer) {}
    /** 투어와 같은 조회·트랜잭션에서 읽은 매물의 공개 버전 ID. 응답의 published 판단에 쓴다. */
    record Tours(List<ListingTour> tours, UUID publishedTourId) {}
    record Reviewed(ListingTour tour, UUID publishedTourId) {}

    private final ListingRepository repository;
    private final ObjectProvider<ListingMedia> media;

    Listings(ListingRepository repository, ObjectProvider<ListingMedia> media) {
        this.repository = repository;
        this.media = media;
    }

    @Transactional
    public Listing create(UUID owner, String title) {
        UUID id = UUID.randomUUID();
        repository.insert(id, owner, requireTitle(title), Instant.now());
        return repository.findById(id).orElseThrow();
    }

    public List<Listing> mine(UUID owner) {
        return repository.findByOwner(owner);
    }

    public Listing owned(UUID owner, UUID id) {
        return owned(repository.findById(id), owner);
    }

    @Transactional
    public Listing patch(UUID owner, UUID id, JsonNode body) {
        if (body == null || !body.isObject()) throw badRequest("Send a JSON object");
        Listing current = owned(repository.findByIdForUpdate(id), owner);
        if (current.status() == Status.HIDDEN) throw conflict("A hidden listing cannot be edited");
        Listing next = current;
        for (Map.Entry<String, JsonNode> field : body.properties()) {
            if (!EDITABLE.contains(field.getKey())) throw badRequest("Field cannot be changed: " + field.getKey());
            next = apply(next, field.getKey(), field.getValue());
        }
        if ((next.latitude() == null) != (next.longitude() == null)) {
            throw badRequest("Set latitude and longitude together");
        }
        next = withApproximateLocation(next);
        if (next.status() == Status.PUBLISHED && !next.hasPublicationFields()) {
            throw conflict("A published listing must keep its required fields");
        }
        repository.update(next, Instant.now());
        return repository.findById(id).orElseThrow();
    }

    public List<ListingMedia.JobSummary> jobs(UUID owner, UUID id) {
        owned(owner, id);
        return requireMedia().jobsOf(id);
    }

    public Tours tours(UUID owner, UUID id) {
        Listing listing = owned(owner, id);
        return new Tours(repository.findTours(id), listing.publishedTourId());
    }

    @Transactional
    public Reviewed approve(UUID owner, UUID id, UUID tourId) {
        Listing listing = editable(owner, id);
        ListingTour tour = tour(listing, tourId);
        if (tour.reviewStatus() == ReviewStatus.APPROVED) return new Reviewed(tour, listing.publishedTourId());
        if (tour.reviewStatus() == ReviewStatus.REJECTED) throw conflict("A rejected tour cannot be approved");
        Instant now = now();
        // approvedAt은 처음 승인한 시각이며 원본 보관 기한의 기준이다. 중복 승인으로 늘어나지 않는다.
        ListingTour approved = new ListingTour(tour.id(), tour.listingId(), tour.jobId(), ReviewStatus.APPROVED,
                owner, now, tour.approvedAt() == null ? now : tour.approvedAt(), tour.createdAt());
        repository.updateReview(approved);
        return new Reviewed(approved, listing.publishedTourId());
    }

    @Transactional
    public Reviewed reject(UUID owner, UUID id, UUID tourId) {
        Listing listing = editable(owner, id);
        ListingTour tour = tour(listing, tourId);
        if (tour.reviewStatus() == ReviewStatus.REJECTED) return new Reviewed(tour, listing.publishedTourId());
        if (tour.id().equals(listing.publishedTourId())) {
            throw conflict("Unpublish or publish another tour before rejecting this one");
        }
        ListingTour rejected = new ListingTour(tour.id(), tour.listingId(), tour.jobId(), ReviewStatus.REJECTED,
                owner, now(), tour.approvedAt(), tour.createdAt());
        repository.updateReview(rejected);
        return new Reviewed(rejected, listing.publishedTourId());
    }

    @Transactional
    public Listing publish(UUID owner, UUID id, UUID tourId) {
        if (tourId == null) throw badRequest("Choose a tour to publish");
        Listing listing = editable(owner, id);
        // 투어가 이 매물에 속하지 않거나 승인되지 않았으면 공개 조건 미충족이다.
        ListingTour tour = repository.findTourForUpdate(id, tourId)
                .filter(found -> found.reviewStatus() == ReviewStatus.APPROVED)
                .orElseThrow(() -> conflict("Publish requires an approved tour of this listing"));
        if (!listing.hasPublicationFields()) throw conflict("Fill in the required listing fields before publishing");
        return save(withState(listing, Status.PUBLISHED, tour.id()));
    }

    @Transactional
    public Listing unpublish(UUID owner, UUID id) {
        Listing listing = owned(repository.findByIdForUpdate(id), owner);
        if (listing.status() == Status.HIDDEN) throw conflict("A hidden listing can only be restored by an admin");
        if (listing.status() == Status.DRAFT) return listing;
        return save(withState(listing, Status.DRAFT, null));
    }

    @Transactional
    public Listing hide(UUID id) {
        Listing listing = repository.findByIdForUpdate(id).orElseThrow(Listings::missing);
        if (listing.status() == Status.HIDDEN) return listing;
        return save(withState(listing, Status.HIDDEN, null));
    }

    @Transactional
    public Listing unhide(UUID id) {
        Listing listing = repository.findByIdForUpdate(id).orElseThrow(Listings::missing);
        if (listing.status() != Status.HIDDEN) throw conflict("The listing is not hidden");
        return save(withState(listing, Status.DRAFT, null));
    }

    /** bbox는 minLng,minLat,maxLng,maxLat이다. 날짜 변경선을 넘는 범위는 지원하지 않는다. */
    public List<Listing> publicArea(String bbox) {
        if (bbox == null) throw badRequest("Specify bbox=minLng,minLat,maxLng,maxLat");
        String[] parts = bbox.split(",", -1);
        if (parts.length != 4) throw badRequest("Specify bbox=minLng,minLat,maxLng,maxLat");
        BigDecimal minLng = coordinate(parts[0], 180);
        BigDecimal minLat = coordinate(parts[1], 90);
        BigDecimal maxLng = coordinate(parts[2], 180);
        BigDecimal maxLat = coordinate(parts[3], 90);
        if (minLng.compareTo(maxLng) > 0 || minLat.compareTo(maxLat) > 0) throw badRequest("Invalid bbox range");
        return repository.findPublishedInArea(minLat, maxLat, minLng, maxLng, MAX_PUBLIC_RESULTS);
    }

    public Listing publicDetail(UUID id) {
        return repository.findById(id).filter(listing -> listing.status() == Status.PUBLISHED)
                .orElseThrow(Listings::missing);
    }

    /**
     * 공개 투어의 읽기 URL을 발급한다. 스토리지 호출을 DB 잠금 안에 두지 않으려고 트랜잭션 없이
     * 발급한 뒤 공개 상태를 다시 확인하고, 그사이 공개 해제·숨김이 커밋됐으면 URL을 회수한다.
     */
    @Transactional(propagation = Propagation.NEVER)
    public PublicTour openTour(UUID id) {
        ListingMedia files = requireMedia();
        var target = repository.findPublishedTour(id).orElseThrow(Listings::missing);
        var link = files.readResult(target.jobId()).orElseThrow(Listings::missing);
        boolean stillPublished = repository.findPublishedTour(id).filter(target::equals).isPresent();
        if (!stillPublished) {
            files.revoke(link);
            throw missing();
        }
        return new PublicTour(target.tourId(), link.transfer());
    }

    /** 매물에 연결된 작업이 RESULT_READY가 되는 트랜잭션 안에서 투어 버전을 하나 만든다. */
    @Transactional(propagation = Propagation.MANDATORY)
    public void createTour(UUID listingId, UUID jobId) {
        repository.insertTour(UUID.randomUUID(), listingId, jobId, Instant.now());
    }

    /** 작업 생성 전 확인. 숨김 직후 생성된 작업도 계속 처리되므로 여기서 매물을 잠그지 않는다. */
    void requireUploadTarget(UUID listingId, String ownerId) {
        Listing listing = repository.findById(listingId).orElseThrow(Listings::missing);
        if (!listing.ownerId().toString().equals(ownerId)) throw missing();
        if (listing.status() == Status.HIDDEN) throw conflict("A hidden listing cannot receive uploads");
    }

    /** DB는 초 단위로 저장하므로 응답 시각도 같은 정밀도로 맞춘다. */
    private static Instant now() {
        return Instant.now().truncatedTo(ChronoUnit.SECONDS);
    }

    private ListingMedia requireMedia() {
        ListingMedia files = media.getIfAvailable();
        if (files == null) throw new ResponseStatusException(SERVICE_UNAVAILABLE, "Storage is not configured");
        return files;
    }

    private Listing editable(UUID owner, UUID id) {
        Listing listing = owned(repository.findByIdForUpdate(id), owner);
        if (listing.status() == Status.HIDDEN) throw conflict("A hidden listing can only be restored by an admin");
        return listing;
    }

    private ListingTour tour(Listing listing, UUID tourId) {
        return repository.findTourForUpdate(listing.id(), tourId).orElseThrow(Listings::missing);
    }

    private Listing save(Listing listing) {
        repository.update(listing, Instant.now());
        return repository.findById(listing.id()).orElseThrow();
    }

    private static Listing owned(java.util.Optional<Listing> listing, UUID owner) {
        // 남의 매물도 없는 매물과 같은 응답을 준다.
        return listing.filter(found -> found.ownerId().equals(owner)).orElseThrow(Listings::missing);
    }

    private static Listing withState(Listing l, Status status, UUID publishedTourId) {
        return new Listing(l.id(), l.ownerId(), status, l.title(), l.description(), l.address(), l.regionName(),
                l.latitude(), l.longitude(), l.approxLatitude(), l.approxLongitude(), l.depositWon(),
                l.monthlyRentWon(), l.areaM2(), l.roomType(), publishedTourId, l.createdAt(), l.updatedAt());
    }

    private static Listing withApproximateLocation(Listing l) {
        return new Listing(l.id(), l.ownerId(), l.status(), l.title(), l.description(), l.address(), l.regionName(),
                l.latitude(), l.longitude(), approximate(l.latitude(), 90), approximate(l.longitude(), 180), l.depositWon(),
                l.monthlyRentWon(), l.areaM2(), l.roomType(), l.publishedTourId(), l.createdAt(), l.updatedAt());
    }

    /** 0.01° 격자 칸의 중심. 같은 칸의 매물은 정확한 좌표와 관계없이 같은 값을 갖는다. */
    static BigDecimal approximate(BigDecimal value, int limit) {
        if (value == null) return null;
        BigDecimal center = value.movePointRight(2).setScale(0, RoundingMode.FLOOR).movePointLeft(2).add(CELL_CENTER)
                .setScale(3);
        // 위도 90°·경도 180°는 마지막 칸에 넣어 방문자 bbox 허용 범위 안에 둔다.
        return center.min(BigDecimal.valueOf(limit).subtract(CELL_CENTER));
    }

    private static Listing apply(Listing l, String field, JsonNode value) {
        String title = l.title(), description = l.description(), address = l.address(), region = l.regionName();
        BigDecimal latitude = l.latitude(), longitude = l.longitude(), area = l.areaM2();
        Long deposit = l.depositWon(), rent = l.monthlyRentWon();
        RoomType roomType = l.roomType();
        switch (field) {
            case "title" -> title = requireTitle(value.isString() ? value.asString() : null);
            case "description" -> description = text(value, field, 2000);
            case "address" -> address = text(value, field, 200);
            case "regionName" -> region = text(value, field, 100);
            case "latitude" -> latitude = degrees(value, field, 90);
            case "longitude" -> longitude = degrees(value, field, 180);
            case "depositWon" -> deposit = won(value, field);
            case "monthlyRentWon" -> rent = won(value, field);
            case "areaM2" -> area = area(value);
            case "roomType" -> roomType = roomType(value);
            default -> throw badRequest("Field cannot be changed: " + field);
        }
        return new Listing(l.id(), l.ownerId(), l.status(), title, description, address, region, latitude, longitude,
                l.approxLatitude(), l.approxLongitude(), deposit, rent, area, roomType, l.publishedTourId(),
                l.createdAt(), l.updatedAt());
    }

    private static String requireTitle(String title) {
        String stripped = title == null ? "" : title.strip();
        if (stripped.isEmpty() || stripped.length() > 100) throw badRequest("Title must be 1–100 characters");
        return stripped;
    }

    private static String text(JsonNode value, String field, int maxLength) {
        if (value.isNull()) return null;
        if (!value.isString()) throw badRequest(field + " must be text");
        String text = value.asString().strip();
        if (text.isEmpty()) return null;
        if (text.length() > maxLength) throw badRequest(field + " is too long");
        return text;
    }

    private static BigDecimal degrees(JsonNode value, String field, int limit) {
        if (value.isNull()) return null;
        if (!finiteNumber(value)) throw badRequest(field + " must be a number");
        BigDecimal degrees = value.decimalValue();
        if (degrees.abs().compareTo(BigDecimal.valueOf(limit)) > 0) throw badRequest(field + " is out of range");
        return degrees.setScale(6, RoundingMode.HALF_UP);
    }

    private static Long won(JsonNode value, String field) {
        if (value.isNull()) return null;
        if (!value.isIntegralNumber() || !value.canConvertToLong() || value.longValue() < 0) {
            throw badRequest(field + " must be a non-negative integer");
        }
        return value.longValue();
    }

    private static BigDecimal area(JsonNode value) {
        if (value.isNull()) return null;
        if (!finiteNumber(value)) throw badRequest("areaM2 must be a number");
        BigDecimal area = value.decimalValue().setScale(2, RoundingMode.HALF_UP);
        if (area.signum() <= 0 || area.compareTo(MAX_AREA) > 0) throw badRequest("areaM2 is out of range");
        return area;
    }

    private static RoomType roomType(JsonNode value) {
        if (value.isNull()) return null;
        if (!value.isString()) throw badRequest("roomType must be text");
        try {
            return RoomType.valueOf(value.asString());
        } catch (IllegalArgumentException invalid) {
            throw badRequest("Unknown roomType");
        }
    }

    /** JSON 범위를 넘는 1e500 같은 값은 Jackson이 무한대로 읽으므로 유한한 수만 받는다. */
    private static boolean finiteNumber(JsonNode value) {
        return value.isNumber() && (!value.isFloatingPointNumber() || Double.isFinite(value.doubleValue()));
    }

    private static BigDecimal coordinate(String text, int limit) {
        // 지수 표기(1e-500000000 등)는 SQL 파라미터로 바꿀 때 거대한 문자열을 만들 수 있어 받지 않는다.
        if (!PLAIN_COORDINATE.matcher(text).matches()) throw badRequest("bbox must contain plain decimal numbers");
        try {
            BigDecimal value = new BigDecimal(text.strip());
            if (value.abs().compareTo(BigDecimal.valueOf(limit)) > 0) throw badRequest("bbox is out of range");
            return value;
        } catch (NumberFormatException invalid) {
            throw badRequest("bbox must contain numbers");
        }
    }

    private static ResponseStatusException missing() { return new ResponseStatusException(NOT_FOUND, "Listing not found"); }
    private static ResponseStatusException conflict(String reason) { return new ResponseStatusException(CONFLICT, reason); }
    private static ResponseStatusException badRequest(String reason) { return new ResponseStatusException(BAD_REQUEST, reason); }
}
