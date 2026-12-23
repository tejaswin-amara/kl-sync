# KLU ERP Shared Contract (`v1`)

Versioned HTML fixture and JSON Schema contract shared byte-identically between
**`kl-sync`** (`src/lib/scrapers/*`, `src/lib/timetable-parser.ts`,
`src/app/dashboard/attendance/page.tsx`) and **`chatlens`**
(`src/erp/scrapers.py`).

All fixtures under `tests/contracts/erp/` are **100% synthetic** and contain
zero real PII (roll numbers like `2400000001`, name `Student One`, synthetic
courses `25CS1001E`–`25CS1004E`, rooms `B101`–`C205`, and fake CSRF tokens).

## Contract Artifacts

| File | Purpose |
| --- | --- |
| `tests/contracts/erp/attendance.v1.schema.json` | JSON Schema Draft 2020-12 for normalized LTPS-grouped attendance (`contractVersion: "1.0"`). |
| `tests/contracts/erp/timetable.v1.schema.json` | JSON Schema Draft 2020-12 for normalized T05 weekly timetable matrices (`contractVersion: "1.0"`). |
| `tests/contracts/erp/login.html` | Yii2 login form with `_csrf`, `LoginForm[*]` fields, and `#loginFormCaptcha-image`. |
| `tests/contracts/erp/attendance-ltps.html` | Multi-component LTPS attendance table covering `SAFE`, `WARNING`, and `CRITICAL` thresholds. |
| `tests/contracts/erp/timetable-t05.html` | T05 matrix timetable with periods `1..13`, `-RoomNo-` cells, VAC (`-V`), Audit (`-A`), and empty Period `6`. |
| `tests/contracts/erp/marks.html` | Internal marks table with `Max Marks` and `Secured Marks` columns. |
| `tests/contracts/erp/session-expired.html` | HTTP 200 redirect/render back to the Yii2 login form indicating session expiry. |
| `tests/contracts/erp/rate-limited.html` | ERP rate-limit HTML body (`Too many requests. Please try again in one minute.`). |

## Attendance LTPS Grouping & Normalization

### Canonical Table Headers (`attendance-ltps.html`)

```text
Course Code | Course Title | LTPS Type | Section | Conducted Hours | Attended Hours | Absent | Attendance %
```

These headers match both scrapers without aliasing:

- `kl-sync`: `parseGenericTable` emits row dicts; `groupAttendanceRows` strips
  `-(L|P|S|T|V|A)` suffixes to group by base `courseCode`, uppercases
  `courseTitle` via `normalizeBaseTitle`, resolves component type from
  `LTPS Type` (falling back to code suffix), and computes the weighted overall
  percentage.
- `chatlens`: `parse_attendance_records` matches `code+course`, `title`,
  `ltps`/`type`, `section`, `conducted`, `attended`, `absent`, and `%`.

### LTPS Component Weights

| Component | Code | Weight |
| --- | --- | --- |
| Lecture | `L` | `1.0` |
| Practical | `P` | `0.5` |
| Skilling | `S` | `0.25` |
| Tutorial | `T` | `0.25` |
| VAC | `V` | `0.25` |
| Audit | `A` | `0.25` |
| Aggregate (fallback only, no synthetic split) | `AGG` | `1.0` |

### Weighted Percentage & Status Thresholds

- Component percentage: `round((attended / conducted) * 100, 2)` when `conducted > 0`.
- Course overall percentage: `round(sum(component.percentage * component.weight) / sum(component.weight), 2)`.
- Status thresholds (per component and per course):
  - `SAFE`: `percentage >= 85`
  - `WARNING`: `75 <= percentage < 85`
  - `CRITICAL`: `percentage < 75`
- Optional projection metrics (`chatlens` safe-bunk/recovery rules):
  - `safeBunks85 = floor((100 * attended - 85 * conducted) / 85)` when `100 * attended >= 85 * conducted`
  - `recoveryNeeded85 = ceil((85 * conducted - 100 * attended) / 15)` otherwise
  - `safeBunks75 = floor((100 * attended - 75 * conducted) / 75)` when `100 * attended >= 75 * conducted`
  - `recoveryNeeded75 = ceil((75 * conducted - 100 * attended) / 25)` otherwise

### Golden Fixture Expected Outputs (`attendance-ltps.html`)

| Course | Total | Weighted Overall % | Status |
| --- | --- | --- | --- |
| `25CS1001E` (`L` 16/20, `P` 10/10, `S` 8/8) | `34/38` | `88.57` | `SAFE` |
| `25CS1002E` (`L` 16/20, `T` 6/8) | `22/28` | `79.00` | `WARNING` |
| `25CS1003E` (`L` 14/20) | `14/20` | `70.00` | `CRITICAL` |

## Timetable T05 Normalization & Period 6 Lunch Invariant

### Canonical Matrix Headers & Cell Format (`timetable-t05.html`)

- First column header MUST be `Day` (also accepted as `Oday` / `day` by `chatlens`).
- Period column headers MUST be pure numeric strings `1` through `13` so
  `chatlens` (`col.isdigit()`) and `kl-sync` (`normalizeSlotKey`) both parse
  them identically.
- Empty slots use `-`.
- Class cells follow:
  `<COURSE_CODE>-<COMPONENT> - <SECTION> -RoomNo-<ROOM>`
  Example: `25CS1001E-L - S-10 -RoomNo-B101`
  - **Parser compatibility note:** keep **no space** between the hyphen and
    `RoomNo-` (`-RoomNo-`). `chatlens`'s regex
    `^([A-Z0-9]+)(?:-([A-Za-z]))?\s*-\s*(.*?)\s*-RoomNo-(.*)$` requires
    `-RoomNo-` directly; `kl-sync`'s `parseCellContent` matches both
    `-RoomNo-` and `- RoomNo-`.

### Period 6 Lunch Invariant

- `lunchPeriod` is ALWAYS `6`.
- `periodsPresent` MUST contain `6` for matrix layouts even when period `6` is
  blank (`-`) or omitted in raw HTML.
- Both repositories emit a lunch slot for period `6` (`isLunch: true`,
  `courseCode: "LUNCH BREAK"`, `room: ""`, `raw: "LUNCH BREAK"`) whenever no
  class occupies period `6`.
- `kl-sync` inserts `LUNCH BREAK` inside `parseTimetable()`; `chatlens` skips
  `-` cells inside `parse_timetable_records()` and normalizes the missing
  period `6` slot at the contract layer.

### Component Codes

| Suffix | `kl-sync` Label | Contract `component` |
| --- | --- | --- |
| `L` | `Lecture` | `L` |
| `P` | `Practical` | `P` |
| `S` | `Skill` | `S` |
| `T` | `Tutorial` | `T` |
| `V` | `VAC` | `V` |
| `A` | `Audit` | `A` |

## Marks Extraction (`marks.html`)

Canonical headers:

```text
Course Code | Course Title | Component | Max Marks | Secured Marks
```

- `kl-sync` returns raw parsed row objects preserving exact column headers.
- `chatlens` maps columns to `course_code`, `course_name`, `component`,
  `max_marks`, `secured_marks`, and `percentage = round((secured_marks / max_marks) * 100, 2)`.
- `Max Marks` MUST include `Max` (checked before `Marks` in `chatlens`) and
  `Secured Marks` MUST include `Secured` so both scrapers keep the columns
  distinct.

## Login Form & Anti-Bot Signals (`login.html`)

Required DOM selectors:

- `<form id="login-form" action="/index.php?r=site%2Flogin" method="post">`
- `<input type="hidden" name="_csrf" value="...">`
- `<img id="loginFormCaptcha-image" src="/index.php?r=site%2Fcaptcha&amp;v=...">`
- `LoginForm[username]`, `LoginForm[password]`, `LoginForm[captcha]`,
  `LoginForm[qr_code]`, `LoginForm[rememberMe]`, `login-button`

## Session-Expiry & Rate-Limit Detection Signals

### Session Expired (`session-expired.html`)

The ERP often responds with HTTP `200 OK` containing the login form instead of
HTTP `401`. Treat the response as session-expired if **any** of the following
appear:

1. `id="login-form"`
2. `action="https://newerp.kluniversity.in/index.php?r=site%2Flogin"` or
   `action="/index.php?r=site%2Flogin"`
3. `name="LoginForm[` without `UniversityMasterAcademicTimetableView` (timetable route)

`kl-sync` throws an error containing `Session expired`, which `/api/erp-proxy/[module]`
translates to HTTP `401`.

### Rate Limited (`rate-limited.html`)

Treat the response as rate-limited if HTTP status is `429` **or** the body
contains any of:

1. `Too many requests`
2. `Please try again in one minute`
3. `try again in 1 minute`

`kl-sync` throws `ERPRateLimitError` (respecting `Retry-After` or defaulting to
`60` seconds), which `/api/erp-proxy/[module]` translates to HTTP `429` with
`Retry-After: 60` and `isRateLimit: true`.

## Mirroring & Parity Verification

- `kl-sync` validates all fixtures and both JSON Schemas in
  `src/lib/scrapers/erp-contract.test.ts`.
- `chatlens` mirrors `tests/contracts/erp/**` byte-identically (verify with
  SHA-256 checksums) and validates via `tests/test_erp_contract.py`.
- Breaking changes to required fields, enum values, or invariants MUST bump
  the schema filename and `contractVersion` (e.g., `v2` / `"2.0"`).
