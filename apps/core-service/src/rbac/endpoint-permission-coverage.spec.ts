/**
 * [RBAC] Invariant: every admin/owner endpoint of Core and Planning declares
 * its permission AND runs PermissionsGuard (metadata alone enforces nothing).
 * A new admin endpoint without a permission fails this test.
 */
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { ROLES_KEY } from '../auth/roles.decorator';
import {
  ADMIN_PERMISSIONS,
  OWNER_SCOPED_KEY,
  PermissionsGuard,
  REQUIRED_PERMISSIONS_KEY,
} from '@shared/rbac';
import { UsersController } from '../users/users.controller';
import { AdminPermissionsController } from '../users/admin-permissions.controller';
import { RestaurantsController } from '../restaurants/restaurants.controller';
import { AdminRestaurantsController } from '../restaurants/admin-restaurants.controller';
import { DishesController } from '../restaurants/dishes.controller';
import { RecommendationsController } from '../restaurants/recommendations.controller';
import { ReviewsController } from '../reviews/reviews.controller';
import { AdminReviewsController } from '../reviews/admin-reviews.controller';
import { ContactsController } from '../contacts/contacts.controller';
import { InteractionsController } from '../interactions/interactions.controller';
import { FavoritesController } from '../favorites/favorites.controller';
import { TasteDnaController } from '../taste-dna/taste-dna.controller';
import { AuthController } from '../auth/auth.controller';
import { ItinerariesController } from '../../../planning-service/src/itineraries/itineraries.controller';

/** Role-guarded endpoints that intentionally have no route-level permission. */
const EXEMPT: Record<string, string> = {
  'RestaurantsController.reviewRestaurant':
    'approve -> data_quality.approve, reject -> data_quality.reject: checked in the service (depends on the body)',
  'AdminPermissionsController.getPermissionCatalog':
    'read-only list of permission names, no data',
  'UsersController.updatePermissions':
    "@Roles('super_admin') only: permission management is not grantable",
};

const CONTROLLERS: any[] = [
  UsersController,
  AdminPermissionsController,
  RestaurantsController,
  AdminRestaurantsController,
  DishesController,
  RecommendationsController,
  ReviewsController,
  AdminReviewsController,
  ContactsController,
  InteractionsController,
  FavoritesController,
  TasteDnaController,
  AuthController,
  ItinerariesController,
];

function endpoints() {
  const rows: Array<{
    name: string;
    roles?: string[];
    permissions?: string[];
    ownerScoped?: boolean;
    guards: unknown[];
  }> = [];
  for (const controller of CONTROLLERS) {
    const proto = controller.prototype;
    for (const key of Object.getOwnPropertyNames(proto)) {
      const handler = proto[key];
      if (key === 'constructor' || typeof handler !== 'function') continue;
      if (Reflect.getMetadata('path', handler) === undefined) continue;
      const pick = (meta: string) =>
        Reflect.getMetadata(meta, handler) ??
        Reflect.getMetadata(meta, controller);
      rows.push({
        name: `${controller.name}.${key}`,
        roles: pick(ROLES_KEY),
        permissions: pick(REQUIRED_PERMISSIONS_KEY),
        ownerScoped: pick(OWNER_SCOPED_KEY),
        guards: [
          ...(Reflect.getMetadata(GUARDS_METADATA, controller) || []),
          ...(Reflect.getMetadata(GUARDS_METADATA, handler) || []),
        ],
      });
    }
  }
  return rows;
}

describe('[RBAC] endpoint permission coverage (Core + Planning)', () => {
  const rows = endpoints();
  const privileged = rows.filter((row) =>
    (row.roles || []).some((role) =>
      ['admin', 'owner', 'super_admin'].includes(role),
    ),
  );

  it('finds the admin surface', () => {
    expect(privileged.length).toBeGreaterThanOrEqual(25);
  });

  it('every admin/owner endpoint declares a permission and runs PermissionsGuard (or is explicitly exempt)', () => {
    const offenders = privileged
      .filter((row) => !EXEMPT[row.name])
      .filter(
        (row) =>
          !row.permissions?.length || !row.guards.includes(PermissionsGuard),
      )
      .map((row) => row.name);
    expect(offenders).toEqual([]);
  });

  it('only declares permissions from the catalog', () => {
    for (const row of rows) {
      for (const permission of row.permissions || []) {
        expect(ADMIN_PERMISSIONS as readonly string[]).toContain(permission);
      }
    }
  });

  it('owner access is explicit: only owner-scoped endpoints admit the owner role', () => {
    for (const row of privileged) {
      const admitsOwner = (row.roles || []).includes('owner');
      expect([row.name, admitsOwner]).toEqual([
        row.name,
        Boolean(row.ownerScoped),
      ]);
    }
  });

  it('keeps the exempt list small and accurate', () => {
    for (const name of Object.keys(EXEMPT)) {
      expect(privileged.map((row) => row.name)).toContain(name);
    }
  });
});
