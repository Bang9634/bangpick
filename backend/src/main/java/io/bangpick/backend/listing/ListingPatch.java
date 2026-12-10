package io.bangpick.backend.listing;

import static org.springframework.http.HttpStatus.BAD_REQUEST;

import io.bangpick.backend.listing.Listing.Details;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeSet;
import java.util.regex.Pattern;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;

/**
 * 등록자 PATCH 본문을 검증해 매물에 적용한다. 값 규칙은 contracts/README.md "매물과 투어 공개"를 따른다.
 * null은 값을 지우고(미확인), 알 수 없는 필드·코드·범위 밖 값은 400이다.
 */
final class ListingPatch {
    private static final BigDecimal MAX_AREA = new BigDecimal("99999.99");
    private static final Pattern DATE = Pattern.compile("\\d{4}-\\d{2}-\\d{2}");

    // 기본 정보·위치
    private String title, description, address, addressDetail, buildingName, regionName;
    private BigDecimal latitude, longitude;
    // 거래 조건·상세 항목
    private Listing.PropertyType propertyType;
    private Listing.TransactionType transactionType;
    private Listing.RoomStructure roomStructure;
    private Long salePriceWon, depositWon, monthlyRentWon, maintenanceFeeWon;
    private List<String> maintenanceIncluded, options;
    private BigDecimal areaM2, supplyAreaM2;
    private Integer floor, totalFloors, roomCount, bathroomCount, minContractMonths;
    private Listing.Direction direction;
    private Listing.DirectionBasis directionBasis;
    private LocalDate approvalDate, moveInDate;
    private Boolean parkingAvailable, petsAllowed, moveInRegistration, jeonseLoanAvailable;
    private Listing.HeatingType heatingType;
    private Listing.MoveInType moveInType;
    private boolean featuresChanged;

    private ListingPatch(Listing l) {
        title = l.title(); description = l.description(); address = l.address(); addressDetail = l.addressDetail();
        buildingName = l.buildingName(); regionName = l.regionName(); latitude = l.latitude(); longitude = l.longitude();
        Details d = l.details();
        propertyType = d.propertyType(); transactionType = d.transactionType(); roomStructure = d.roomStructure();
        salePriceWon = d.salePriceWon(); depositWon = d.depositWon(); monthlyRentWon = d.monthlyRentWon();
        maintenanceFeeWon = d.maintenanceFeeWon(); maintenanceIncluded = d.maintenanceIncluded();
        areaM2 = d.areaM2(); supplyAreaM2 = d.supplyAreaM2(); floor = d.floor(); totalFloors = d.totalFloors();
        roomCount = d.roomCount(); bathroomCount = d.bathroomCount(); direction = d.direction();
        directionBasis = d.directionBasis(); approvalDate = d.approvalDate(); parkingAvailable = d.parkingAvailable();
        heatingType = d.heatingType(); moveInType = d.moveInType(); moveInDate = d.moveInDate();
        minContractMonths = d.minContractMonths(); petsAllowed = d.petsAllowed();
        moveInRegistration = d.moveInRegistration(); jeonseLoanAvailable = d.jeonseLoanAvailable(); options = d.options();
    }

    record Result(Listing listing, boolean featuresChanged) {}

    /** 근사 좌표는 적용하지 않는다. 호출하는 쪽이 정확한 좌표로 다시 계산한다. */
    static Result apply(Listing current, JsonNode body) {
        if (body == null || !body.isObject()) throw badRequest("Send a JSON object");
        ListingPatch patch = new ListingPatch(current);
        for (Map.Entry<String, JsonNode> field : body.properties()) patch.set(field.getKey(), field.getValue());
        patch.validate();
        return new Result(patch.build(current), patch.featuresChanged);
    }

    private void set(String field, JsonNode v) {
        switch (field) {
            case "title" -> title = requireTitle(v.isString() ? v.asString() : null);
            case "description" -> description = text(v, field, 2000);
            case "address" -> address = text(v, field, 200);
            case "addressDetail" -> addressDetail = text(v, field, 100);
            case "buildingName" -> buildingName = text(v, field, 100);
            case "regionName" -> regionName = text(v, field, 100);
            case "latitude" -> latitude = degrees(v, field, 90);
            case "longitude" -> longitude = degrees(v, field, 180);
            case "propertyType" -> propertyType = code(v, field, Listing.PropertyType.class);
            case "transactionType" -> transactionType = code(v, field, Listing.TransactionType.class);
            case "roomStructure" -> roomStructure = code(v, field, Listing.RoomStructure.class);
            case "salePriceWon" -> salePriceWon = won(v, field);
            case "depositWon" -> depositWon = won(v, field);
            case "monthlyRentWon" -> monthlyRentWon = won(v, field);
            case "maintenanceFeeWon" -> maintenanceFeeWon = won(v, field);
            case "maintenanceIncluded" -> { maintenanceIncluded = codes(v, field, Listing.FEE_ITEM_CODES); featuresChanged = true; }
            case "options" -> { options = codes(v, field, Listing.OPTION_CODES); featuresChanged = true; }
            case "areaM2" -> areaM2 = area(v, field);
            case "supplyAreaM2" -> supplyAreaM2 = area(v, field);
            case "floor" -> floor = integer(v, field, -10, 200);
            case "totalFloors" -> totalFloors = integer(v, field, 1, 200);
            case "roomCount" -> roomCount = integer(v, field, 0, 50);
            case "bathroomCount" -> bathroomCount = integer(v, field, 0, 50);
            case "minContractMonths" -> minContractMonths = integer(v, field, 1, 120);
            case "direction" -> direction = code(v, field, Listing.Direction.class);
            case "directionBasis" -> directionBasis = code(v, field, Listing.DirectionBasis.class);
            case "approvalDate" -> approvalDate = date(v, field);
            case "moveInDate" -> moveInDate = date(v, field);
            case "parkingAvailable" -> parkingAvailable = bool(v, field);
            case "petsAllowed" -> petsAllowed = bool(v, field);
            case "moveInRegistration" -> moveInRegistration = bool(v, field);
            case "jeonseLoanAvailable" -> jeonseLoanAvailable = bool(v, field);
            case "heatingType" -> heatingType = code(v, field, Listing.HeatingType.class);
            case "moveInType" -> moveInType = code(v, field, Listing.MoveInType.class);
            default -> throw badRequest("Field cannot be changed: " + field);
        }
    }

    private void validate() {
        if ((latitude == null) != (longitude == null)) throw badRequest("Set latitude and longitude together");
        // 입주 날짜는 '날짜 지정'일 때만 의미가 있다. 다른 입주 시기로 바꾸면 날짜를 지운다.
        if (moveInType != Listing.MoveInType.DATE) moveInDate = null;
        else if (moveInDate == null) throw badRequest("moveInDate is required when moveInType is DATE");
        if (floor != null && totalFloors != null && floor > totalFloors) throw badRequest("floor is above totalFloors");
    }

    private Listing build(Listing l) {
        Details details = new Details(propertyType, transactionType, roomStructure, salePriceWon, depositWon,
                monthlyRentWon, maintenanceFeeWon, maintenanceIncluded, areaM2, supplyAreaM2, floor, totalFloors,
                roomCount, bathroomCount, direction, directionBasis, approvalDate, parkingAvailable, heatingType,
                moveInType, moveInDate, minContractMonths, petsAllowed, moveInRegistration, jeonseLoanAvailable,
                options);
        return new Listing(l.id(), l.ownerId(), l.status(), title, description, address, addressDetail, buildingName,
                regionName, latitude, longitude, l.approxLatitude(), l.approxLongitude(), details, l.publishedTourId(),
                l.hidden(), l.createdAt(), l.updatedAt());
    }

    static String requireTitle(String title) {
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

    private static BigDecimal area(JsonNode value, String field) {
        if (value.isNull()) return null;
        if (!finiteNumber(value)) throw badRequest(field + " must be a number");
        BigDecimal area = value.decimalValue().setScale(2, RoundingMode.HALF_UP);
        if (area.signum() <= 0 || area.compareTo(MAX_AREA) > 0) throw badRequest(field + " is out of range");
        return area;
    }

    private static Integer integer(JsonNode value, String field, int min, int max) {
        if (value.isNull()) return null;
        if (!value.isIntegralNumber() || !value.canConvertToInt()) throw badRequest(field + " must be an integer");
        int number = value.intValue();
        if (number < min || number > max) throw badRequest(field + " is out of range");
        return number;
    }

    private static Boolean bool(JsonNode value, String field) {
        if (value.isNull()) return null;
        if (!value.isBoolean()) throw badRequest(field + " must be true, false or null");
        return value.booleanValue();
    }

    private static LocalDate date(JsonNode value, String field) {
        if (value.isNull()) return null;
        if (!value.isString() || !DATE.matcher(value.asString()).matches()) throw badRequest(field + " must be YYYY-MM-DD");
        LocalDate date;
        try {
            date = LocalDate.parse(value.asString());
        } catch (DateTimeParseException invalid) {
            throw badRequest(field + " is not a valid date");
        }
        // MySQL DATE의 범위(1000-01-01~9999-12-31) 밖은 저장 단계에서 500이 되므로 미리 거른다.
        if (date.getYear() < 1000) throw badRequest(field + " is out of range");
        return date;
    }

    private static <E extends Enum<E>> E code(JsonNode value, String field, Class<E> type) {
        if (value.isNull()) return null;
        if (!value.isString()) throw badRequest(field + " must be text");
        try {
            return Enum.valueOf(type, value.asString());
        } catch (IllegalArgumentException invalid) {
            throw badRequest("Unknown " + field);
        }
    }

    /** 코드 배열 전체를 바꾼다. null은 빈 배열과 같고, 중복·알 수 없는 코드는 400이다. */
    private static List<String> codes(JsonNode value, String field, List<String> allowed) {
        if (value.isNull()) return List.of();
        if (!value.isArray()) throw badRequest(field + " must be an array");
        TreeSet<String> result = new TreeSet<>();
        for (JsonNode item : value) {
            if (!item.isString() || !allowed.contains(item.asString())) throw badRequest("Unknown code in " + field);
            if (!result.add(item.asString())) throw badRequest("Duplicate code in " + field);
        }
        return List.copyOf(new ArrayList<>(result));
    }

    /** JSON 범위를 넘는 1e500 같은 값은 Jackson이 무한대로 읽으므로 유한한 수만 받는다. */
    private static boolean finiteNumber(JsonNode value) {
        return value.isNumber() && (!value.isFloatingPointNumber() || Double.isFinite(value.doubleValue()));
    }

    private static ResponseStatusException badRequest(String reason) {
        return new ResponseStatusException(BAD_REQUEST, reason);
    }
}
