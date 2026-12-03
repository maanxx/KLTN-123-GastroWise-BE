import { parseSeedCliArgs, resolveSeedTargetConfig } from './seed-demo';

describe('M10.3 Demo Seeder CLI Environment & Safety Guards', () => {
  it('defaults to local env and dry-run mode', () => {
    const args = parseSeedCliArgs([]);
    expect(args.env).toBe('local');
    expect(args.mode).toBe('dry-run');
    expect(args.confirmAtlas).toBe(false);
  });

  it('rejects --env=atlas --apply without --confirm-atlas', () => {
    const args = parseSeedCliArgs(['--env=atlas', '--apply']);
    expect(() =>
      resolveSeedTargetConfig(args, {
        ATLAS_SEED_CORE_URI:
          'mongodb+srv://u:p@cluster01.3vzzq9q.mongodb.net/gastro_core_staging',
        ATLAS_SEED_ALLOWED_HOSTS: 'cluster01.3vzzq9q.mongodb.net',
        ATLAS_SEED_CORE_DB: 'gastro_core_staging',
        ATLAS_SEED_PLANNING_DB: 'gastro_planning_staging',
      }),
    ).toThrow(/--confirm-atlas/);
  });

  it('rejects forbidden or shared DB names and unapproved Atlas hosts', () => {
    const args = parseSeedCliArgs(['--env=atlas', '--dry-run']);
    expect(() =>
      resolveSeedTargetConfig(args, {
        ATLAS_SEED_CORE_URI:
          'mongodb+srv://u:p@other-cluster.mongodb.net/gastro_core_staging',
        ATLAS_SEED_ALLOWED_HOSTS: 'cluster01.3vzzq9q.mongodb.net',
        ATLAS_SEED_CORE_DB: 'gastro_core_staging',
        ATLAS_SEED_PLANNING_DB: 'gastro_planning_staging',
      }),
    ).toThrow(/unapproved Atlas host/);

    expect(() =>
      resolveSeedTargetConfig(args, {
        ATLAS_SEED_CORE_URI:
          'mongodb+srv://u:p@cluster01.3vzzq9q.mongodb.net/gastrowise',
        ATLAS_SEED_ALLOWED_HOSTS: 'cluster01.3vzzq9q.mongodb.net',
        ATLAS_SEED_CORE_DB: 'gastrowise',
        ATLAS_SEED_PLANNING_DB: 'gastro_planning_staging',
      }),
    ).toThrow(/forbidden Atlas database/);
  });

  it('resolves valid Atlas staging config with redacted credentials when --confirm-atlas is set', () => {
    const args = parseSeedCliArgs([
      '--env=atlas',
      '--apply',
      '--confirm-atlas',
    ]);
    const cfg = resolveSeedTargetConfig(args, {
      ATLAS_SEED_CORE_URI:
        'mongodb+srv://migrator:TopSecret123@cluster01.3vzzq9q.mongodb.net/gastro_core_staging',
      ATLAS_SEED_ALLOWED_HOSTS: 'cluster01.3vzzq9q.mongodb.net',
      ATLAS_SEED_CORE_DB: 'gastro_core_staging',
      ATLAS_SEED_PLANNING_DB: 'gastro_planning_staging',
    });

    expect(cfg.env).toBe('atlas');
    expect(cfg.coreDbName).toBe('gastro_core_staging');
    expect(cfg.planningDbName).toBe('gastro_planning_staging');
    expect(cfg.coreUriRedacted).not.toContain('TopSecret123');
  });
});
