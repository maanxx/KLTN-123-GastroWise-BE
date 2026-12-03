import { parseSeedCliArgs, resolveSeedTargetConfig } from './seed-demo';

describe('M10.3 Demo Seeder CLI Environment & Safety Guards', () => {
  const validAtlasEnv = {
    ATLAS_SEED_CORE_URI:
      'mongodb+srv://migrator:TopSecret123@cluster01.3vzzq9q.mongodb.net/gastro_core_staging',
    ATLAS_SEED_ALLOWED_HOSTS: 'cluster01.3vzzq9q.mongodb.net',
    ATLAS_SEED_CORE_DB: 'gastro_core_staging',
    ATLAS_SEED_PLANNING_DB: 'gastro_planning_staging',
  };

  it('defaults to local env and dry-run mode', () => {
    const args = parseSeedCliArgs([]);
    expect(args.env).toBe('local');
    expect(args.mode).toBe('dry-run');
    expect(args.confirmAtlas).toBe(false);
  });

  it('rejects --env=atlas --apply without --confirm-atlas', () => {
    const args = parseSeedCliArgs(['--env=atlas', '--apply']);
    expect(() => resolveSeedTargetConfig(args, validAtlasEnv)).toThrow(
      /--confirm-atlas/,
    );
  });

  it('rejects unapproved Atlas host', () => {
    const args = parseSeedCliArgs(['--env=atlas', '--dry-run']);
    expect(() =>
      resolveSeedTargetConfig(args, {
        ...validAtlasEnv,
        ATLAS_SEED_CORE_URI:
          'mongodb+srv://u:p@other-cluster.mongodb.net/gastro_core_staging',
      }),
    ).toThrow(/unapproved Atlas host/);
  });

  it('rejects production, legacy, arbitrary, and swapped Core/Planning database names', () => {
    const args = parseSeedCliArgs(['--env=atlas', '--dry-run']);

    // Production DB rejection
    expect(() =>
      resolveSeedTargetConfig(args, {
        ...validAtlasEnv,
        ATLAS_SEED_CORE_DB: 'gastro_core',
        ATLAS_SEED_PLANNING_DB: 'gastro_planning',
      }),
    ).toThrow(/Refusing unapproved Atlas database target/);

    // Legacy DB rejection
    expect(() =>
      resolveSeedTargetConfig(args, {
        ...validAtlasEnv,
        ATLAS_SEED_CORE_DB: 'gastrowise',
      }),
    ).toThrow(/Refusing unapproved Atlas database target/);

    // Arbitrary DB name rejection
    expect(() =>
      resolveSeedTargetConfig(args, {
        ...validAtlasEnv,
        ATLAS_SEED_CORE_DB: 'arbitrary_custom_db',
      }),
    ).toThrow(/Refusing unapproved Atlas database target/);

    // Swapped Core/Planning combination rejection
    expect(() =>
      resolveSeedTargetConfig(args, {
        ...validAtlasEnv,
        ATLAS_SEED_CORE_DB: 'gastro_planning_staging',
        ATLAS_SEED_PLANNING_DB: 'gastro_core_staging',
      }),
    ).toThrow(/Refusing unapproved Atlas database target/);
  });

  it('accepts exact approved staging databases with redacted credentials when --confirm-atlas is set', () => {
    const args = parseSeedCliArgs([
      '--env=atlas',
      '--apply',
      '--confirm-atlas',
    ]);
    const cfg = resolveSeedTargetConfig(args, validAtlasEnv);

    expect(cfg.env).toBe('atlas');
    expect(cfg.coreDbName).toBe('gastro_core_staging');
    expect(cfg.planningDbName).toBe('gastro_planning_staging');
    expect(cfg.coreUriRedacted).not.toContain('TopSecret123');
  });
});
