/**
 * [M13.3] Single source of truth for which restaurants anonymous and regular
 * users may see. A restaurant is public only when it is open (or a legacy
 * document without a status, which the schema treats as open), is not
 * flagged for manual review, and was not rejected by an admin.
 *
 * Returns a new object on every call: Mongoose may cast a filter in place,
 * so filters must never share nested objects between queries.
 */
export function publicVisibilityFilter(): Record<string, unknown> {
  return {
    status: { $in: ['open', null] },
    requiresManualReview: { $ne: true },
    reviewStatus: { $ne: 'rejected' },
  };
}

/** Read-only reference copy of the rule, for documentation and tests. */
export const PUBLIC_RESTAURANT_VISIBILITY_FILTER: Readonly<
  Record<string, unknown>
> = Object.freeze(publicVisibilityFilter());

export const RESTAURANT_REVIEW_STATUSES = ['approved', 'rejected'] as const;
export type RestaurantReviewStatus =
  (typeof RESTAURANT_REVIEW_STATUSES)[number];

/** Adds the visibility rule to an existing Mongo filter without mutating it. */
export function withPublicVisibility(
  filter: Record<string, unknown>,
): Record<string, unknown> {
  if (!filter || Object.keys(filter).length === 0) {
    return publicVisibilityFilter();
  }
  return { $and: [filter, publicVisibilityFilter()] };
}

// [RBAC] isPrivilegedRestaurantViewer(role) was removed: viewing non-public
// restaurants now requires `restaurants.read` (hasPermission in @shared/rbac).

/**
 * Whether a restaurant awaits or failed review. Such records are hidden even
 * from their detail page; a plain `closed` restaurant is still viewable by ID
 * so existing favorites and itineraries can show it as closed.
 */
export function isUnverifiedRestaurant(doc: unknown): boolean {
  if (!doc || typeof doc !== 'object') {
    return true;
  }
  const record = doc as {
    status?: unknown;
    requiresManualReview?: unknown;
    reviewStatus?: unknown;
  };
  return (
    record.status === 'pending' ||
    record.requiresManualReview === true ||
    record.reviewStatus === 'rejected'
  );
}

/** Mongo form of isUnverifiedRestaurant (new object on every call). */
export function unverifiedRestaurantFilter(): Record<string, unknown> {
  return {
    $or: [
      { status: 'pending' },
      { requiresManualReview: true },
      { reviewStatus: 'rejected' },
    ],
  };
}

export function isPubliclyListedRestaurant(doc: unknown): boolean {
  if (isUnverifiedRestaurant(doc)) {
    return false;
  }
  const status = (doc as { status?: unknown }).status;
  return status === 'open' || status === undefined || status === null;
}
