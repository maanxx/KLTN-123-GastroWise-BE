import { HttpService } from '@nestjs/axios';
import {
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { AxiosRequestConfig } from 'axios';
import { firstValueFrom } from 'rxjs';
import {
  describeAiError,
  getUpstreamStatus,
  toAiClientException,
} from '../restaurants/ai-integration.util';
import { NUTRITION_AI_CONFIG } from './nutrition-ai.config';
import type {
  NutritionAiConfig,
  NutritionAiConfigResult,
} from './nutrition-ai.config';
import type { NutritionPortionBody } from './dto/nutrition-portion-request.dto';

/**
 * Payload of the AI Nutrition API, returned to the client unchanged
 * (decision Q155: the AI N2b contract is the source of truth). Core never
 * computes, fills, renames or relabels a field: `official`, `data_quality`,
 * `blockers`, `reference_notice` and every `null` reach the client as the AI
 * service sent them.
 */
export type NutritionPayload = Record<string, unknown>;

export const NUTRITION_UNAVAILABLE_MESSAGE =
  'Dịch vụ dinh dưỡng tạm thời không khả dụng';
export const NUTRITION_INVALID_INPUT_MESSAGE =
  'Yêu cầu tra cứu dinh dưỡng không hợp lệ';
export const NUTRITION_DISH_NOT_FOUND_MESSAGE =
  'Không tìm thấy món ăn trong dữ liệu dinh dưỡng';
export const NUTRITION_INGREDIENT_NOT_FOUND_MESSAGE =
  'Không tìm thấy nguyên liệu trong dữ liệu dinh dưỡng';

/** Upper bound for an AI response body (the full dish list is a few KB). */
export const NUTRITION_AI_MAX_RESPONSE_BYTES = 1024 * 1024;

/**
 * The AI service answers 404 with `"<kind> <id>: not in dataset"` for an
 * unknown dish or ingredient. Any other 404 (wrong base URL, route missing
 * on the target app) is a configuration fault, not a missing entity.
 */
const ENTITY_NOT_IN_DATASET = /: not in dataset$/;

type ShapeCheck = (data: Record<string, unknown>) => boolean;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const hasDishList: ShapeCheck = (data) => Array.isArray(data.dishes);
const hasOfficialAnd =
  (field: string): ShapeCheck =>
  (data) =>
    typeof data.official === 'boolean' && isPlainObject(data[field]);

interface ProxyCall {
  method: 'GET' | 'POST';
  path: string;
  params?: Record<string, string>;
  data?: NutritionPortionBody;
  shape: ShapeCheck;
  notFoundMessage?: string;
}

@Injectable()
export class NutritionService {
  private readonly logger = new Logger(NutritionService.name);

  constructor(
    private readonly httpService: HttpService,
    @Inject(NUTRITION_AI_CONFIG)
    private readonly configResult: NutritionAiConfigResult,
  ) {
    if (!configResult.ok) {
      this.logger.warn(
        `AI Nutrition proxy disabled (routes answer 503): ${configResult.reason}`,
      );
    }
  }

  listDishes(): Promise<NutritionPayload> {
    return this.forward({
      method: 'GET',
      path: '/nutrition/dishes',
      shape: hasDishList,
    });
  }

  getDish(
    dishKey: string,
    includeReferenceValues: boolean,
  ): Promise<NutritionPayload> {
    return this.forward({
      method: 'GET',
      path: `/nutrition/dishes/${encodeURIComponent(dishKey)}`,
      params: { include_reference_values: String(includeReferenceValues) },
      shape: hasOfficialAnd('nutrition'),
      notFoundMessage: NUTRITION_DISH_NOT_FOUND_MESSAGE,
    });
  }

  getPortion(
    dishKey: string,
    portion: NutritionPortionBody,
  ): Promise<NutritionPayload> {
    return this.forward({
      method: 'POST',
      path: `/nutrition/dishes/${encodeURIComponent(dishKey)}/portion`,
      data: portion,
      shape: hasOfficialAnd('portion'),
      notFoundMessage: NUTRITION_DISH_NOT_FOUND_MESSAGE,
    });
  }

  getIngredient(ingredientId: string): Promise<NutritionPayload> {
    return this.forward({
      method: 'GET',
      path: `/nutrition/ingredients/${encodeURIComponent(ingredientId)}`,
      shape: hasOfficialAnd('ingredient'),
      notFoundMessage: NUTRITION_INGREDIENT_NOT_FOUND_MESSAGE,
    });
  }

  private requireConfig(): NutritionAiConfig {
    if (!this.configResult.ok) {
      throw new ServiceUnavailableException(NUTRITION_UNAVAILABLE_MESSAGE);
    }
    return this.configResult.config;
  }

  private async forward(call: ProxyCall): Promise<NutritionPayload> {
    const config = this.requireConfig();
    const request: AxiosRequestConfig = {
      method: call.method,
      url: `${config.baseUrl}${call.path}`,
      params: call.params,
      data: call.data,
      headers: {
        Accept: 'application/json',
        ...(call.data !== undefined
          ? { 'Content-Type': 'application/json' }
          : {}),
        'X-Internal-AI-Key': config.key,
      },
      timeout: config.timeoutMs,
      // Never follow a redirect: it would carry the internal key elsewhere.
      maxRedirects: 0,
      maxContentLength: NUTRITION_AI_MAX_RESPONSE_BYTES,
      responseType: 'json',
    };

    let data: unknown;
    try {
      const response = await firstValueFrom(
        this.httpService.request<unknown>(request),
      );
      data = response.data;
    } catch (error: unknown) {
      throw this.toClientError(call, error);
    }

    if (!isPlainObject(data) || !call.shape(data)) {
      this.logger.error(
        `AI nutrition ${call.method} ${call.path}: response does not match the N2b contract`,
      );
      throw new ServiceUnavailableException(NUTRITION_UNAVAILABLE_MESSAGE);
    }
    return data;
  }

  private toClientError(call: ProxyCall, error: unknown): HttpException {
    const status = getUpstreamStatus(error);
    if (status === 404 && call.notFoundMessage && isEntityNotFound(error)) {
      return new NotFoundException(call.notFoundMessage);
    }
    this.logger.error(
      `AI nutrition ${call.method} ${call.path} failed: ${describeAiError(error)}`,
    );
    if (status === 404) {
      // Route missing on the target: misconfigured URL, not a missing entity.
      return new ServiceUnavailableException(NUTRITION_UNAVAILABLE_MESSAGE);
    }
    return toAiClientException(error, {
      invalidInput: NUTRITION_INVALID_INPUT_MESSAGE,
      unavailable: NUTRITION_UNAVAILABLE_MESSAGE,
    });
  }
}

function isEntityNotFound(error: unknown): boolean {
  const detail = (error as { response?: { data?: { detail?: unknown } } })
    ?.response?.data?.detail;
  return typeof detail === 'string' && ENTITY_NOT_IN_DATASET.test(detail);
}
