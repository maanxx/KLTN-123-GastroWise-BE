# Q161: IP client cho rate limit của Core sau proxy Render

- **Phạm vi:** cách Core xác định IP client cho `AuthRateLimitGuard` (login, đăng ký, OTP quên/đặt lại mật khẩu, 2FA) và `NutritionRateLimitGuard` (kế thừa).
- **Không đổi:** mức giới hạn, thông báo 429, API contract, nghiệp vụ Nutrition, `main.ts`, Express `trust proxy`.
- **Code:** `apps/core-service/src/auth/guards/client-ip.ts`, dùng trong `auth-rate-limit.guard.ts`.

## 1. Lỗi trước Q161

- Express `trust proxy` tắt, nên `req.ip` luôn là địa chỉ TCP peer.
- Trên Render, TCP peer là proxy của Render, không phải client. Mọi client dùng **chung một bucket**.
  - Ví dụ: 10 lần login sai từ bất kỳ đâu trong 15 phút sẽ khoá login theo IP cho **mọi người**. Nutrition: 60 GET/phút cho toàn bộ người dùng.
- Guard có nhánh dự phòng đọc phần tử **đầu tiên** của `X-Forwarded-For` khi `req.ip` rỗng. Client tự ghi được phần tử này. Trên request thật nhánh này không chạy, nhưng đây là đường giả mạo.

## 2. Topology của Render

Render **không** công bố header hay số hop (`render.com/docs/web-services` chỉ nói load balancer kết thúc TLS rồi chuyển HTTP vào service). Topology dưới đây ghép từ các nguồn sau.

| Nguồn | Nội dung |
|---|---|
| Probe chỉ đọc `GET https://gastrowise-core.onrender.com/health` (2026-12-13) | Response có `server: cloudflare`, `cf-ray: …-HKG`, `rndr-id`, `x-render-origin-server: Render`: request đi qua Cloudflare rồi tới Render. |
| `render.com/docs/ddos-protection` | Render dùng Cloudflare phía trước. |
| `render.com/docs/free`, `/private-network` | Web service free **không nhận** traffic private network: mọi request tới Core đều đi qua edge công khai. |
| `render.com/docs/environment-variables` | Render luôn đặt `RENDER=true`. |
| Header đo được trên web service Render (arcjet-js issue #3899; decemberraingomez/Thesis-Repository issue #36) | `X-Forwarded-For: <client>, <Cloudflare 172.71.x / 162.158.x>, <Render 10.x>`. TCP peer: `::1` hoặc `127.0.0.1` (proxy cục bộ của instance free), health check từ `10.x`. Với `trust proxy = 1`, `req.ip` = `10.x`. |
| Demo header (johnbeynon/header-test, tác giả ghi "support @renderinc") | `X-Forwarded-For` client tự gửi **được giữ lại**, Render nối thêm vào bên phải: `<giả>, <client>, <Cloudflare>, <10.x>`. |

**Chuỗi Core nhận được** (TCP peer ở cuối):

```
client ──> Cloudflare edge ──> Render proxy (10.x) ──> [proxy cục bộ 127.0.0.1] ──> Core
X-Forwarded-For: <client tự ghi...>, <client>, <Cloudflare>, <10.x>     TCP peer: 127.0.0.1
```

Mỗi hop nối địa chỉ nó nhận kết nối vào bên phải. Phần bên trái `<client>` do client ghi, không tin được.

## 3. Vì sao không dùng `app.set('trust proxy', …)`

| Giá trị | Kết quả trên chuỗi trên |
|---|---|
| `true` | Lấy phần tử trái nhất: client **giả mạo được**. |
| `1` | Lấy `10.x` (proxy Render): vẫn chung bucket. |
| `2` | Lấy IP Cloudflare: chung bucket theo edge. |
| `3` | Đúng cho instance free hiện tại. Nếu Render bỏ proxy cục bộ (ví dụ đổi gói) thì chuỗi ngắn đi một hop, và `3` đọc phần tử client tự ghi: **giả mạo được**. |
| Danh sách dải (loopback, private, dải Cloudflare) | Không giới hạn được số hop Cloudflare. Request gửi từ Cloudflare Workers mang IP Cloudflare (`2a06:98c0:3600::103`) nên được tin, và phần tử giả bên trái nó thành IP client: **giả mạo được**. |

Ngoài ra, bật `trust proxy` toàn cục còn đổi `req.protocol`, `req.hostname` (Express đọc `X-Forwarded-Proto/Host`). Q161 không cần điều đó, nên Express giữ mặc định.

## 4. Thiết kế

`resolveClientIp(peer, xForwardedFor, mode)`, chế độ chọn từ biến môi trường:

| `CORE_TRUST_PROXY` | `RENDER` | Chế độ |
|---|---|---|
| không đặt | `true` (Render tự đặt) | `render` |
| không đặt | khác | `none` |
| `render` | bất kỳ | `render` |
| `none` hoặc `false` | bất kỳ | `none` (công tắc tắt) |
| giá trị khác (`true`, `1`, `3`, …) | bất kỳ | `none`, log cảnh báo lúc khởi động |

- **`none`:** IP client = TCP peer. Không đọc `X-Forwarded-For`. Đây là hành vi cũ khi chạy local, docker-compose (sau nginx gateway) và test.
- **`render`:** đi từ TCP peer ra phía client:
  1. tin địa chỉ loopback (`127.0.0.0/8`, `::1`) và private (`10/8`, `172.16/12`, `192.168/16`, `fc00::/7`): mạng nội bộ của Render;
  2. tin **tối đa một** địa chỉ Cloudflare (dải công bố ở `cloudflare.com/ips`, kiểm 2026-12-13), và chỉ khi nó đứng ngay sau các hop nội bộ;
  3. địa chỉ kế tiếp là **IP client**. Phần tử bên trái nó không bao giờ được đọc.
- Một hop tin cậy mà phía sau không có địa chỉ hợp lệ (thiếu, `unknown`, có cổng) thì giữ chính hop đó làm key. Kết quả là chung bucket nhưng không giả mạo được.
- IPv4-mapped (`::ffff:1.2.3.4`) được chuẩn hoá thành `1.2.3.4`; IPv6 viết thường.
- Guard lấy TCP peer từ `req.socket.remoteAddress`, chỉ dùng `req.ip` khi không có socket (đối tượng test). Bỏ hẳn nhánh dự phòng đọc `X-Forwarded-For`.
- **Log** (không bao giờ in địa chỉ):
  - lúc khởi động, `AuthModule` ghi chế độ, ví dụ `Rate limit client IP: trust proxy mode "render" (RENDER=true (set by Render)).`;
  - ở chế độ `render`, mỗi instance guard ghi một lần dạng chuỗi, ví dụ `Client IP chain (trust proxy: render): loopback > private > cloudflare > [public] (+1 further left, ignored)`.

## 5. Ảnh hưởng tới các limiter

| Route | Giới hạn (không đổi) | Key | Trên Render sau Q161 |
|---|---|---|---|
| `POST /auth/register` | 5 / 15 phút | IP + email | bucket IP theo từng client; bucket email giữ nguyên |
| `POST /auth/login` | 10 / 15 phút | IP + email | như trên |
| `POST /auth/forgot-password` (gửi OTP) | 5 / 15 phút | IP + email | như trên |
| `POST /auth/reset-password` (kiểm OTP) | 5 / 15 phút | IP + email | như trên |
| `POST /auth/2fa/reset-password` | 5 / 15 phút | IP + email | như trên |
| `POST /auth/2fa/generate` | 10 / 15 phút | IP + userId | bucket IP theo từng client; bucket user giữ nguyên |
| `POST /auth/2fa/enable` | 5 / 15 phút | IP + userId | như trên |
| `GET /nutrition/dishes`, `/dishes/:key`, `/ingredients/:id` | 60 / phút / route | IP | theo từng client |
| `POST /nutrition/dishes/:key/portion` | 30 / phút | IP | theo từng client |

- Một người dùng không còn bị khoá vì người khác.
- Bucket theo email và theo user vẫn chặn brute-force một tài khoản từ nhiều IP.
- Ngoài Render (`none`): không đổi gì.
- Giới hạn vẫn in-memory, theo từng instance (như trước).

## 6. Kiểm thử

| Kiểm tra | Kết quả |
|---|---|
| `client-ip.spec.ts` (thuần + guard) | 52 test: chuỗi đo được, chuỗi không có proxy cục bộ hoặc không có Cloudflare, tiền tố giả (300 tiền tố ngẫu nhiên), Workers, private sau Cloudflare, phần tử rác, IPv6, cấu hình env, log không chứa địa chỉ |
| `auth-rate-limit.client-ip.http.spec.ts` (Express thật, supertest) | 26 test: 7 route auth × {xoay tiền tố giả vẫn 429, client khác không bị ảnh hưởng, bucket email/user vẫn giữ}, `RENDER=true`, chế độ `none`/không hợp lệ bỏ qua `X-Forwarded-For`, metadata giới hạn không đổi |
| `nutrition.client-ip.http.spec.ts` | 4 test: 60 GET / 30 POST theo từng client dù xoay tiền tố giả, bucket theo route, chế độ `none`, hằng số và metadata 60/30 không đổi |
| Mutation (19 đột biến) | 19/19 bị bắt: giữ nguyên code cũ, `trust proxy` = `true`/`1`/`3`, tin mọi hop Cloudflare, tin private sau Cloudflare, bỏ tự nhận Render, nhận `true`, dự phòng `X-Forwarded-For`, `req.ip` trước socket, log có địa chỉ, nhảy qua phần tử rác, đổi giới hạn 60/30/10/5, chế độ `none` đọc `X-Forwarded-For`, không tin loopback, không tin Cloudflare |
| E2E local (Core build `dist`, Mongo container riêng, curl) | 21/21: chế độ `render`, `RENDER=true`, mặc định, `CORE_TRUST_PROXY=true` |

## 7. Xác minh sau khi deploy (người dùng thực hiện)

Không cần đặt biến nào trên Render: `RENDER=true` đã có sẵn.

1. **Log khởi động** trên Render: `trust proxy mode "render" (RENDER=true (set by Render))`.
2. **Log chuỗi** sau request đầu tiên vào route có rate limit, ví dụ `loopback > private > cloudflare > [public]`.
   - Nếu `[...]` rơi vào `private` hoặc `cloudflare`: key đang là proxy, chung bucket nhưng **không** giả mạo được. Mang dòng log về để chỉnh.
3. **Kiểm hành vi** (sau khi Core có N3a; route trả 503 vẫn được đếm):
   ```bash
   # Máy A: 60 lần 503 (hoặc 200), lần 61 -> 429
   for i in $(seq 1 61); do curl -s -o /dev/null -w "%{http_code}\n" https://gastrowise-core.onrender.com/api/v1/nutrition/dishes; done | sort | uniq -c
   # Máy A, mỗi lần một X-Forwarded-For giả: vẫn 429 (không mở bucket mới)
   curl -s -o /dev/null -w "%{http_code}\n" -H "X-Forwarded-For: 198.51.100.$RANDOM" https://gastrowise-core.onrender.com/api/v1/nutrition/dishes
   # Máy B, mạng khác (ví dụ 4G), trong cùng phút: 503/200, không phải 429
   ```
4. **Công tắc tắt:** đặt `CORE_TRUST_PROXY=none` trên Render là quay về hành vi cũ, không cần deploy code.

## 8. Giới hạn còn lại

- Dải IP Cloudflare được ghi cứng. Nếu Cloudflare thêm dải mới, key rơi về IP edge (chung bucket theo edge, không giả mạo được).
- Nếu Render bỏ Cloudflare, hop công khai đầu tiên sẽ là client. Khi đó, request từ một IP thuộc dải Cloudflare (Workers) có thể được tin thêm một hop.
- IPv6 tính theo địa chỉ đầy đủ. Một client có cả dải `/64` có thể xoay địa chỉ. Gom theo `/64` cần quyết định riêng.
- Vẫn in-memory theo instance. Nhiều instance thì cần store chung (Redis).
