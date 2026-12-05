import {
  BadRequestException,
  HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';

/**
 * Timeout (ms) cho từng loại lời gọi sang AI microservice.
 * Giữ dưới proxy_read_timeout 30s của Nginx để Core luôn trả lỗi rõ ràng
 * trước khi gateway cắt kết nối.
 */
export const AI_TIMEOUT_MS = {
  /** Thời tiết: AI gọi Open-Meteo (timeout 3s) rồi chạy recommend. */
  weather: 8000,
  /** Ngữ cảnh thời tiết phụ trợ cho gợi ý cá nhân hóa: lỗi thì bỏ qua. */
  weatherContext: 4000,
  /** Nhận diện ảnh món ăn (YOLO trên CPU). */
  predictFood: 20000,
} as const;

/** Response của AI `POST /predict-food` (các trường Core đọc tới). */
export interface AiPredictFoodResponse {
  food_name?: string | null;
  confidence?: number | null;
  is_confident?: boolean;
  nutrition?: Record<string, unknown> | null;
  message?: string;
}

/** Response của AI `POST /weather-recommend` (các trường Core đọc tới). */
export interface AiWeatherResponse {
  weather?: {
    temperature?: number;
    weather_type?: string;
    [key: string]: unknown;
  } | null;
  scores?: Array<{ id?: string | number } | null>;
}

export const MAX_FOOD_IMAGE_BYTES = 8 * 1024 * 1024; // 8 MB, dưới client_max_body_size 10M

const ALLOWED_FOOD_IMAGE_MIME = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

export function isAllowedFoodImageMime(mimetype?: string): boolean {
  return (
    typeof mimetype === 'string' &&
    ALLOWED_FOOD_IMAGE_MIME.has(mimetype.toLowerCase())
  );
}

interface AxiosLikeError {
  code?: string;
  message?: string;
  response?: { status?: number };
}

/** HTTP status của upstream (nếu có) từ lỗi axios. */
export function getUpstreamStatus(error: unknown): number | undefined {
  const status = (error as AxiosLikeError)?.response?.status;
  return typeof status === 'number' ? status : undefined;
}

/** Mô tả ngắn để log, không chứa header hay payload (không lộ X-Internal-AI-Key). */
export function describeAiError(error: unknown): string {
  const err = error as AxiosLikeError;
  const status = getUpstreamStatus(error);
  const parts = [
    status !== undefined ? `status=${status}` : undefined,
    err?.code ? `code=${err.code}` : undefined,
    err?.message ? `message=${err.message}` : undefined,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' ') : 'unknown error';
}

/**
 * Ánh xạ lỗi khi gọi AI microservice sang lỗi HTTP cho client:
 * - Upstream 400/413/415/422 (dữ liệu gửi lên không hợp lệ) -> 400.
 * - Timeout, mất kết nối, upstream 5xx, hoặc lỗi cấu hình khóa nội bộ (401/403) -> 503.
 * Lỗi HttpException đã được ném từ trước thì giữ nguyên.
 */
export function toAiClientException(
  error: unknown,
  messages: { invalidInput: string; unavailable: string },
): HttpException {
  if (error instanceof HttpException) {
    return error;
  }
  const status = getUpstreamStatus(error);
  if (status === 400 || status === 413 || status === 415 || status === 422) {
    return new BadRequestException(messages.invalidInput);
  }
  return new ServiceUnavailableException(messages.unavailable);
}
