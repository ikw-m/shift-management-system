#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
umask 077
suffix=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(8).toString("hex"))')
db="supabase_db_phase3-rehearsal-$suffix"
auth="supabase_auth_phase3-rehearsal-$suffix"
rest="supabase_rest_phase3-rehearsal-$suffix"
network="phase3-rehearsal-$suffix"
db_password=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("hex"))')
jwt_secret=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')
temp_dir=$(mktemp -d)
trap 'docker rm -fv "$rest" "$auth" "$db" >/dev/null 2>&1 || true; docker network rm "$network" >/dev/null 2>&1 || true; rm -rf "$temp_dir"' EXIT
npm install --prefix "$temp_dir" --no-audit --no-fund --no-package-lock esbuild@0.25.12 jsdom@26.1.0 @supabase/supabase-js@2.89.0 @electric-sql/pglite@0.3.15
edge_sdk=$(node -p 'require.resolve("@supabase/supabase-js", { paths: [process.argv[1]] })' "$temp_dir")
PGLITE_MODULE=$(node -p 'require.resolve("@electric-sql/pglite", { paths: [process.argv[1]] })' "$temp_dir") \
  node --test tests/ver87-admin-registration.test.mjs
"$temp_dir/node_modules/.bin/esbuild" supabase/functions/ver87-admin-registration/index.ts \
  --bundle --platform=node "--alias:npm:@supabase/supabase-js@2.89.0=$edge_sdk" \
  --outfile="$temp_dir/edge.cjs"
VER87_EDGE_TEST_BUNDLE="$temp_dir/edge.cjs" node --test tests/ver87-edge-api-keys.test.mjs
"$temp_dir/node_modules/.bin/esbuild" tests/ver87-registration-rehearsal.tsx \
  --bundle --platform=node --jsx=automatic --external:jsdom \
  "--alias:npm:@supabase/supabase-js@2.89.0=$edge_sdk" \
  --define:import.meta.env.DEV=true \
  '--define:import.meta.env.VITE_SUPABASE_URL="http://127.0.0.1:54321"' \
  '--define:import.meta.env.VITE_SUPABASE_ANON_KEY=process.env.PHASE3_SCREEN_ANON_KEY' \
  --outfile="$temp_dir/screens.cjs"

docker network create --internal "$network" >/dev/null
docker run --rm -d --name "$db" --network "$network" \
  -e "POSTGRES_PASSWORD=$db_password" \
  public.ecr.aws/supabase/postgres:17.4.1.074 >/dev/null
i=0
until docker exec "$db" pg_isready -h 127.0.0.1 -U postgres >/dev/null; do
  i=$((i + 1)); [ "$i" -lt 60 ] || { echo 'Local Postgres did not start.' >&2; exit 1; }
  sleep 1
done
printf "alter role supabase_auth_admin password '%s'; alter role authenticator password '%s';\n" "$db_password" "$db_password" |
  docker exec -i -e "PGPASSWORD=$db_password" "$db" psql -U supabase_admin -d postgres -Xq -v ON_ERROR_STOP=1
auth_url=http://127.0.0.1:9999
rest_url=http://127.0.0.1:3000
docker run --rm -d --name "$auth" --network "container:$db" \
  -e "API_EXTERNAL_URL=$auth_url" -e GOTRUE_SITE_URL=http://127.0.0.1 \
  -e GOTRUE_API_HOST=0.0.0.0 -e GOTRUE_API_PORT=9999 -e GOTRUE_DB_DRIVER=postgres \
  -e "GOTRUE_DB_DATABASE_URL=postgres://supabase_auth_admin:$db_password@127.0.0.1:5432/postgres" \
  -e "GOTRUE_JWT_SECRET=$jwt_secret" -e GOTRUE_JWT_ADMIN_ROLES=service_role \
  -e GOTRUE_JWT_AUD=authenticated -e GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated -e GOTRUE_EXTERNAL_EMAIL_ENABLED=true \
  supabase/gotrue:v2.177.0 >/dev/null
docker run --rm -d --name "$rest" --network "container:$db" \
  -e "PGRST_DB_URI=postgres://authenticator:$db_password@127.0.0.1:5432/postgres" \
  -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon -e "PGRST_JWT_SECRET=$jwt_secret" \
  postgrest/postgrest:v12.2.12 >/dev/null
i=0
until docker exec "$db" curl -fsS "$auth_url/health" >/dev/null 2>&1 &&
    docker exec "$db" curl -fsS "$rest_url/" >/dev/null 2>&1; do
  i=$((i + 1)); [ "$i" -lt 40 ] || { echo 'Local Auth or PostgREST did not start.' >&2; exit 1; }
  sleep 1
done
export PHASE3_LOCAL_JWT_SECRET=$jwt_secret PHASE3_REHEARSAL_DB=$db PHASE3_AUTH_URL=$auth_url \
  PHASE3_REST_URL=$rest_url PHASE3_SCREEN_BUNDLE="$temp_dir/screens.cjs"
node --test --test-force-exit "$PHASE3_SCREEN_BUNDLE"
