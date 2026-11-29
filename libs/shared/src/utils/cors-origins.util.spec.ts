import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import {
  LOCAL_DEV_CORS_ORIGINS,
  normalizeExplicitOrigin,
  resolveCorsAllowedOrigins,
} from './cors-origins.util';

describe('CORS allowlist security (shared utility + Nginx Gateway config)', () => {
  describe('normalizeExplicitOrigin', () => {
    it('accepts exact http/https origins and strips trailing slashes', () => {
      expect(normalizeExplicitOrigin('https://gastrowise.vn/')).toBe(
        'https://gastrowise.vn',
      );
      expect(normalizeExplicitOrigin('  http://localhost:3002/  ')).toBe(
        'http://localhost:3002',
      );
    });

    it('rejects wildcard, regex, path, and malformed origins', () => {
      expect(normalizeExplicitOrigin('*')).toBeNull();
      expect(normalizeExplicitOrigin('~^https://gastrowise.*')).toBeNull();
      expect(normalizeExplicitOrigin('https://gastrowise.vn/api')).toBeNull();
      expect(normalizeExplicitOrigin('https://gastrowise.vn; evil')).toBeNull();
      expect(normalizeExplicitOrigin('javascript:alert(1)')).toBeNull();
      expect(normalizeExplicitOrigin('')).toBeNull();
    });
  });

  describe('resolveCorsAllowedOrigins', () => {
    it('fails closed in production and never injects localhost defaults', () => {
      expect(resolveCorsAllowedOrigins({ NODE_ENV: 'production' })).toEqual([]);
      const prodOrigins = resolveCorsAllowedOrigins({
        NODE_ENV: 'production',
        ALLOWED_ORIGINS:
          'https://gastrowise.vn, https://admin.gastrowise.vn/, *, ~^https://evil.*',
      });
      expect(prodOrigins).toEqual([
        'https://gastrowise.vn',
        'https://admin.gastrowise.vn',
      ]);
      expect(prodOrigins).not.toContain('http://localhost:3000');
      expect(prodOrigins).not.toContain('*');
    });

    it('includes local dev defaults only in non-production environments and still rejects wildcards', () => {
      const devOrigins = resolveCorsAllowedOrigins({
        NODE_ENV: 'development',
        ALLOWED_ORIGINS: '*, https://staging.gastrowise.vn',
      });
      for (const localOrigin of LOCAL_DEV_CORS_ORIGINS) {
        expect(devOrigins).toContain(localOrigin);
      }
      expect(devOrigins).toContain('https://staging.gastrowise.vn');
      expect(devOrigins).not.toContain('*');
    });
  });

  describe('Nginx Gateway CORS configuration and generator script', () => {
    const repoRoot = path.resolve(__dirname, '../../../..');
    const nginxConfPath = path.join(repoRoot, 'nginx/nginx.conf');
    const generatorPath = path.join(repoRoot, 'nginx/15-generate-cors-map.sh');

    it('uses fail-closed explicit origin map without wildcard credentials or broad hosting regexes', () => {
      const conf = fs.readFileSync(nginxConfPath, 'utf8');

      // Fail-closed map loading env-generated explicit allowlist
      expect(conf).toContain('map $http_origin $cors_allowed_origin');
      expect(conf).toContain('default "";');
      expect(conf).toContain('include /etc/nginx/conf.d/cors-origins*.map;');

      // Must NOT contain wildcard origin or squattable hosting regexes
      expect(conf).not.toMatch(/Access-Control-Allow-Origin['"]?\s+['"]?\*/);
      expect(conf).not.toContain('vercel\\.app');
      expect(conf).not.toContain('netlify\\.app');
      expect(conf).not.toContain('pages\\.dev');
      expect(conf).not.toContain('onrender\\.com');

      // Conditional CORS headers & strict OPTIONS preflight handling
      expect(conf).toContain('proxy_pass_request_headers on;');
      expect(conf).toContain("add_header 'Vary' 'Origin' always;");
      expect(conf).toContain(
        "add_header 'Access-Control-Allow-Origin' $cors_allowed_origin always;",
      );
      expect(conf).toContain(
        "add_header 'Access-Control-Allow-Credentials' $cors_allow_credentials always;",
      );
      expect(conf).toContain('if ($cors_preflight_action = "deny")');
      expect(conf).toContain('return 403;');
      expect(conf).toContain('if ($cors_preflight_action = "allow")');
      expect(conf).toContain('return 204;');

      // Preserve rate limiting zones
      expect(conf).toContain('zone=api_limit:10m rate=30r/s;');
      expect(conf).toContain('zone=auth_limit:10m rate=5r/s;');
    });

    it('generates exact quoted Nginx map entries and rejects wildcards, regexes, and empty defaults', () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-cors-map-'));
      const outPath = path.join(tmpDir, 'cors-origins.map');

      try {
        // 1. Empty env -> fail-closed (no origins emitted)
        execFileSync('sh', [generatorPath], {
          env: {
            PATH: process.env.PATH || '/usr/bin:/bin',
            CORS_MAP_OUTPUT: outPath,
          },
          stdio: 'pipe',
        });
        const emptyMap = fs.readFileSync(outPath, 'utf8');
        expect(emptyMap).not.toContain('"$http_origin";');

        // 2. Explicit origins mixed with unsafe values -> only exact safe origins emitted
        execFileSync('sh', [generatorPath], {
          env: {
            PATH: process.env.PATH || '/usr/bin:/bin',
            CORS_MAP_OUTPUT: outPath,
            ALLOWED_ORIGINS:
              'http://localhost:3000/, https://admin.gastrowise.vn, *, ~^https://gastrowise-evil.vercel.app$, https://bad.example.com/path, https://inject.example.com;return 200',
            FRONTEND_URL: 'https://gastrowise.vn/',
          },
          stdio: 'pipe',
        });
        const populatedMap = fs.readFileSync(outPath, 'utf8');
        expect(populatedMap).toContain(
          '"http://localhost:3000" "$http_origin";',
        );
        expect(populatedMap).toContain(
          '"https://admin.gastrowise.vn" "$http_origin";',
        );
        expect(populatedMap).toContain(
          '"https://gastrowise.vn" "$http_origin";',
        );
        expect(populatedMap).not.toContain('"*"');
        expect(populatedMap).not.toContain('gastrowise-evil');
        expect(populatedMap).not.toContain('bad.example.com');
        expect(populatedMap).not.toContain('inject.example.com');
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });
});
