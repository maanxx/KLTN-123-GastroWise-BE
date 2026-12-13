# AI Nutrition N3a: Core proxy cho Nutrition API

- **Milestone:** N3a (sau N2b, AI PR #11 đã merge vào AI `main` `c0d8124`).
- **Phạm vi:** 4 endpoint dạng text trong Core. Không nhận ảnh (Q160), không đổi `restaurants.service.ts`, `search-by-image` hay nghiệp vụ nhận diện ảnh.
- **Nguồn contract:** AI N2b (`docs/ai/NUTRITION_N2B_API.md` trong repo AI). Theo Q155, Core **chuyển nguyên** payload của AI: không tính lại, không đổi tên, không điền số, không đổi `null` thành `0`, không thêm nhãn `available`.

## 1. Kiến trúc

```
Client (Web/Mobile, guest được)
  -> Core  /api/v1/nutrition/*        (rate limit, kiểm input, giới hạn body)
     -> AI nutrition app  /nutrition/* (nutrition_main.py, Modal app gastrowise-ai-nutrition)
        header X-Internal-AI-Key = NUTRITION_INTERNAL_AI_KEY (chỉ server-to-server)
```

- App AI nutrition tách khỏi app AI production (`AI_SERVICE_URL`, `/predict-food`).
- Module: `apps/core-service/src/nutrition/`.

## 2. Biến môi trường (Q157)

| Biến (Core) | Ý nghĩa | Phía AI |
|---|---|---|
| `NUTRITION_AI_SERVICE_URL` | URL gốc app nutrition. Local: `http://127.0.0.1:5001`. Chỉ `http(s)`, không user/password, query hay fragment. | `nutrition_main.py` / Modal app `gastrowise-ai-nutrition` |
| `NUTRITION_INTERNAL_AI_KEY` | Key nội bộ **riêng** của app nutrition. **Phải khác** `INTERNAL_AI_KEY`. | Giá trị `INTERNAL_AI_KEY` trong secret riêng `gastrowise-ai-nutrition-secrets` |
| `NUTRITION_AI_TIMEOUT_MS` (tuỳ chọn) | Mặc định 10000; kẹp trong 1000–25000 (dưới 30 s của gateway). | |

- Thiếu hoặc sai cấu hình → Core **vẫn khởi động**, log cảnh báo (chỉ tên biến, không in giá trị), mọi route nutrition trả **503**.
- **Không bao giờ** dùng `AI_SERVICE_URL` hoặc `INTERNAL_AI_KEY` thay thế.
- N3a **không** đặt biến nào trên Render/production. Modal app nutrition **chưa deploy**.

## 3. Endpoints

Tiền tố `/api/v1`. Không cần JWT. Client không gửi và không nhận `X-Internal-AI-Key`.

| Method | Path | Gọi AI | Rate limit (mỗi IP, mỗi route) |
|---|---|---|---|
| GET | `/nutrition/dishes` | `GET /nutrition/dishes` | 60 / phút |
| GET | `/nutrition/dishes/:dishKey?include_reference_values=true\|false` | `GET /nutrition/dishes/{dish_key}` | 60 / phút |
| POST | `/nutrition/dishes/:dishKey/portion` | `POST /nutrition/dishes/{dish_key}/portion` | 30 / phút |
| GET | `/nutrition/ingredients/:ingredientId` | `GET /nutrition/ingredients/{ingredient_id}` | 60 / phút |

- Response 200 = **đúng** JSON của AI (`DishListResponse`, `DishResponse`, `PortionResponse`, `IngredientResponse`).
- `POST .../portion` trả **200** (không phải 201), giống AI.

### Kiểm tra input (trước khi gọi AI)

- `dishKey`, `ingredientId`: `^[a-z0-9_]{1,64}$`, sai → 400.
- `include_reference_values`: không có = `false`; chỉ nhận `true` hoặc `false`, giá trị khác → 400. Query khác bị bỏ qua, **không** chuyển sang AI.
- Body khẩu phần, cùng quy tắc `PortionRequest` của AI:
  - `{"unit":"grams","amount":0<g≤5000}`; `{"unit":"size","size":"S"|"M"|"L"}`; `{"unit":"count","amount":1..50 nguyên}`;
  - `amount` phải là số JSON (chuỗi → 400);
  - **mọi trường khác** (`official`, `data_quality`, `recipe`, `license`, `verification`, `per_100g`, ...) → 400;
  - Core gửi sang AI một object mới chỉ gồm `unit`, `amount`, `size`; `null` bị bỏ.
- Body > 1024 byte → 413. JSON hỏng, `NaN`, `Infinity` → 400 (không bao giờ 500).

### Ánh xạ lỗi

| Tình huống | Core trả |
|---|---|
| AI 404 với `detail` `"<loại> <id>: not in dataset"` | 404 (`Không tìm thấy món ăn/nguyên liệu ...`) |
| AI 404 khác (sai URL, route không có trên app đích) | 503 |
| AI 400/413/415/422 | 400 |
| AI 401/403 (sai key), 3xx (không theo redirect), 429, 5xx, timeout, mất kết nối | 503 |
| AI trả 200 nhưng không đúng contract (không phải object JSON, thiếu `official`/`nutrition`/`portion`/`ingredient`/`dishes`) | 503 |
| Chưa cấu hình | 503 |

- Thông báo 503 chung: `Dịch vụ dinh dưỡng tạm thời không khả dụng`. Không trả chi tiết upstream, URL hay key.
- Log server chỉ ghi method, path, status, mã lỗi (`describeAiError`), không ghi header hay body.

### Bảo mật

- Key AI chỉ thêm ở server. Header `X-Internal-AI-Key`, `Authorization`, `Cookie` của client không được chuyển tiếp.
- `maxRedirects: 0`: không theo redirect, để key không bị gửi tới host khác.
- Response từ AI giới hạn 1 MiB.
- Rate limit dùng cơ chế có sẵn `AuthRateLimitGuard` (in-memory, theo IP + route). `NutritionRateLimitGuard` kế thừa nguyên lớp này, chỉ đổi thông báo 429.

## 4. Kiểm thử

- `nutrition-ai.config.spec.ts`: biến môi trường, tách key (Q157), timeout.
- `nutrition.service.spec.ts`: request gửi đi, chuyển nguyên payload (cùng object), ánh xạ lỗi, kiểm contract, log không chứa key.
- `nutrition.http.spec.ts`: app Nest thật (cùng global pipe, prefix, body limit như `main.ts`), axios thật tới một AI giả lập local: guest, pass-through từng byte, chặn trường lạ, header client, id/flag/body sai, 413, 404/503, redirect, timeout, chưa cấu hình, 429.
- **E2E local** (kit trong `.temp/n3a-e2e/`, không commit): Core build + AI `nutrition_main.py` thật + Mongo container riêng; so sánh response BE với gọi AI trực tiếp cho 5 món, 8 khẩu phần, 5 nguyên liệu; lỗi, 413, 429, sai key, trùng key, chưa cấu hình, AI tắt; quét rò rỉ key.

Chạy unit/integration:
```bash
npx jest apps/core-service/src/nutrition
npm run test:microservices
npx tsc -p tsconfig.build.json --noEmit
```

## 5. Giới hạn

- Hiện chưa món nào có số chính thức (cổng Q156 ở AI): Core chủ yếu trả `blockers`, và số FNDDS tham khảo khi `include_reference_values=true`.
- Rate limit in-memory, theo từng instance. Core chưa bật `trust proxy`, nên sau proxy (Render) `req.ip` có thể là IP của proxy: giới hạn có thể thành chung cho mọi client. Đây là giới hạn sẵn có của `AuthRateLimitGuard`, chưa xác minh trên Render.
- Chưa có endpoint ảnh (Q160), chưa deploy Modal (Q157), chưa đặt biến trên Render.
