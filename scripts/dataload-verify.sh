#!/usr/bin/env bash
# Verifica la calidad e integridad de los datos generados por dataload.mjs.
# Todas las consultas deben dar 0 filas (o el valor esperado indicado).
set -uo pipefail

export PGPASSWORD=bookly_test_local_2026

# q <sql> -> ejecuta la consulta y devuelve el valor (sin cabeceras).
q() {
  psql -h 127.0.0.1 -p 55432 -U bookly_test -d bookly_test -tAc "$1" 2>/dev/null | tr -d ' '
}

fallos=0

check() {
  local etiqueta="$1" esperado="$2" consulta="$3"
  local valor
  valor=$(q "$consulta")
  if [ "$valor" = "$esperado" ]; then
    printf '  \033[0;32m✔\033[0m %-52s %s\n' "$etiqueta" "$valor"
  else
    printf '  \033[0;31m✘\033[0m %-52s %s (esperado %s)\n' "$etiqueta" "$valor" "$esperado"
    fallos=$((fallos + 1))
  fi
}

echo ""
echo "  INTEGRIDAD DE LOS DATOS"
echo "  ─────────────────────────────────────────────────────────"
# Nota: este script valida la base tal como la deja dataload.mjs. Si después
# corrió la suite E2E, su seed agrega servicios, profesionales y reservas
# propios (que no siguen estas reglas) y los controles dan falsos positivos.
# En ese caso hay que regenerar: npm run dataload:reset

# ---------------------------------------------------------------- integridad
check "reservas fuera del horario del profesional" 0 "
with dias as (select 1 g,'MONDAY' d union all select 2,'TUESDAY' union all select 3,'WEDNESDAY'
  union all select 4,'THURSDAY' union all select 5,'FRIDAY' union all select 6,'SATURDAY' union all select 0,'SUNDAY')
select count(*) from bookings b join dias on dias.g = extract(dow from b.start_time)::int
where not exists (select 1 from horario_semanal h where h.profesional_id=b.professional_id
  and h.dia_semana=dias.d and b.start_time::time >= h.hora_inicio and b.end_time::time <= h.hora_fin);"

check "duracion de la cita != duracion del servicio" 0 "
select count(*) from bookings b join servicios s on s.id=b.service_id
where extract(epoch from (b.end_time-b.start_time))/60 <> s.duracion_minutos;"

check "solapamientos en el mismo profesional" 0 "
select count(*) from bookings a join bookings b on a.professional_id=b.professional_id and a.id<b.id
where a.status='CONFIRMADA' and b.status='CONFIRMADA'
  and a.start_time < b.end_time and a.end_time > b.start_time;"

# bookings.start_time es un LocalDateTime (sin zona): se compara contra la
# hora local del servidor, no contra now() de Postgres (que esta en UTC).
check "reservas pasadas sin completar ni cancelar" 0 "
select count(*) from bookings
where start_time < (now() at time zone 'America/Bogota') and status='CONFIRMADA';"

check "reservas en el pasado" 0 "
select count(*) from bookings
where start_time < (now() at time zone 'America/Bogota') and status='CANCELADA' and cancelled_at is null;"

check "reservas sin profesional asignado" 0 "
select count(*) from bookings b where not exists
  (select 1 from profesional_servicio ps where ps.profesional_id=b.professional_id and ps.servicio_id=b.service_id);"

check "citas fuera de rango 08:00-20:00" 0 "
select count(*) from bookings where start_time::time < '08:00' or end_time::time > '20:00';"

check "bloqueos con fin <= inicio" 0 "
select count(*) from bloqueo_agenda where fin <= inicio;"

check "bloqueos en el pasado" 0 "
select count(*) from bloqueo_agenda where fin < now();"

check "notificaciones SENT sin sent_at" 0 "
select count(*) from notification_delivery where status='SENT' and sent_at is null;"

check "notificaciones no-SENT con sent_at" 0 "
select count(*) from notification_delivery where status<>'SENT' and sent_at is not null;"

check "notificaciones FAILED sin error_message" 0 "
select count(*) from notification_delivery where status='FAILED' and error_message is null;"

check "recursos con cantidad <= 0" 0 "
select count(*) from recursos_fisicos where cantidad_total <= 0;"

check "servicios sin profesional que los ofrezca" 0 "
select count(*) from servicios s where s.estado='ACTIVO' and not exists
  (select 1 from profesional_servicio ps where ps.servicio_id=s.id);"

check "auditoria con actor inexistente" 0 "
select count(*) from audit_log a where not exists (select 1 from app_user u where u.id=a.actor_user_id);"

check "auditoria con resource_type invalido" 0 "
select count(*) from audit_log where resource_type not in ('BOOKING','USER','REPORT');"

check "profesionales sin horario de trabajo" 0 "
select count(*) from profesionales p where not exists
  (select 1 from horario_semanal h where h.profesional_id=p.id);"

check "clientes sin ninguna reserva" 0 "
select count(*) from app_user u where u.role='CUSTOMER' and not exists
  (select 1 from bookings b where b.customer_id=u.id);"

check "recursos sin servicio asociado" 0 "
select count(*) from recursos_fisicos r where not exists
  (select 1 from servicio_recurso sr where sr.recurso_id=r.id);"

# ---------------------------------------------------------------- cobertura
echo ""
echo "  COBERTURA"
echo "  ─────────────────────────────────────────────────────────"
for r in "ADMIN:Usuarios admin" "PROFESSIONAL:Usuarios profesional" "CUSTOMER:Usuarios cliente"; do
  rol="${r%%:*}"; etiqueta="${r#*:}"
  n=$(q "select count(*) from app_user where role='$rol';" | tr -d ' ')
  printf '  %-52s %s\n' "$etiqueta" "$n"
done
echo ""
printf '  %-52s %s\n' "Servicios activos" "$(q "select count(*) from servicios where estado='ACTIVO';" | tr -d ' ')"
printf '  %-52s %s\n' "Servicios inactivos" "$(q "select count(*) from servicios where estado='INACTIVO';" | tr -d ' ')"
printf '  %-52s %s\n' "Franjas horarias" "$(q "select count(*) from horario_semanal;" | tr -d ' ')"
printf '  %-52s %s\n' "Reservas (futuras)" "$(q "select count(*) from bookings where start_time >= now();" | tr -d ' ')"
printf '  %-52s %s\n' "Reservas (historicas)" "$(q "select count(*) from bookings where start_time < now();" | tr -d ' ')"
printf '  %-52s %s\n' "Reservas canceladas" "$(q "select count(*) from bookings where status='CANCELADA';" | tr -d ' ')"
printf '  %-52s %s\n' "Bloqueos de agenda" "$(q "select count(*) from bloqueo_agenda;" | tr -d ' ')"
printf '  %-52s %s\n' "Recursos fisicos" "$(q "select count(*) from recursos_fisicos;" | tr -d ' ')"
printf '  %-52s %s\n' "Notificaciones" "$(q "select count(*) from notification_delivery;" | tr -d ' ')"
printf '  %-52s %s\n' "Eventos de auditoria" "$(q "select count(*) from audit_log;" | tr -d ' ')"

echo ""
if [ "$fallos" -eq 0 ]; then
  printf '  \033[0;32m✔ Todos los controles de integridad pasan\033[0m\n\n'
else
  printf '  \033[0;31m✘ %s control(es) fallaron\033[0m\n\n' "$fallos"
fi
exit "$fallos"
