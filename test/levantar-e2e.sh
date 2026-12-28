#!/usr/bin/env bash
# Levanta Postgres de prueba + Supabase falso + Edge Functions + panel, para pruebas de punta a punta.
set -e
cd "$(dirname "$0")/.."
DB=nautica_e2e
psql -h /tmp/pg -p 54329 -U postgres -qc "drop database if exists $DB" -c "create database $DB" >/dev/null
psql -h /tmp/pg -p 54329 -U postgres -d $DB -q -v ON_ERROR_STOP=1 -f test/bootstrap.sql \
  -f supabase/migrations/20261115000001_esquema.sql -f supabase/migrations/20261115000002_catalogo.sql -f supabase/migrations/20261116000001_provincia_y_canal.sql -f supabase/migrations/20261122000001_chat_equipo.sql -f supabase/migrations/20261123000001_volumen.sql -f supabase/migrations/20261127000001_asignacion_privacidad.sql -f supabase/migrations/20261128000001_enviar_multimedia.sql -f supabase/migrations/20261129000001_lineas.sql -f supabase/migrations/20261207000001_videollamada.sql -f supabase/migrations/20261211000001_reparto_gerencia_y_censura.sql >/dev/null 2>&1
psql -h /tmp/pg -p 54329 -U postgres -d $DB -qc "alter table auth.users add column if not exists pass text, add column if not exists meta jsonb default '{}'" >/dev/null
