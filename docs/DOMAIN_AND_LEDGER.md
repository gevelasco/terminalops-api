# Dominio operativo y ledger de gastos

TerminalOps separa **datos operativos** (maniobras, bitácora de flota, coberturas, etc.) del **ledger de gastos** (`expenses`). La app debe ser fiable: un mismo hecho económico no debe contarse dos veces ni escribirse desde dos sitios.

## Regla general

| Capa | Responsabilidad |
|------|-----------------|
| **Dominio** | Fuente de verdad del hecho (bitácora, viaje, tenencia, verificación, etc.). |
| **API** | Persiste dominio y, cuando aplica, **sincroniza** el ledger en el mismo flujo de guardado. |
| **App** | Lee y edita dominio; **no** duplica alta de gastos que el API ya sincroniza. Gastos manuales solo vía módulo Gastos. |
| **Reportes** | KPIs alineados al dominio cuando el ledger es derivado (p. ej. mantenimiento = bitácora, no suma `kind=maintenance` del ledger). |

## Sincronizaciones de ledger (solo API)

Tras guardar el dominio correspondiente, estos servicios son la **única** vía de alta automática:

| Dominio | Servicio |
|---------|----------|
| Entradas de mantenimiento (unidad/equipo) | `FleetMaintenanceExpenseSyncService` |
| Verificaciones (físico-mecánica, etc.) | `FleetVerificationExpenseSyncService` |
| Seguro | `FleetInsuranceExpenseSyncService` |
| GPS | `FleetGpsExpenseSyncService` |
| Tenencia / pagos de tenencia | `FleetTenureExpenseSyncService` |
| Bootstrap histórico | `FleetExpenseBootstrapService` |
| Gastos programados de maniobra | Servicios de ciclo de vida / viajes en API |

La app puede usar `patchExpense` para marcar pago (`paidAt`) de gastos ya generados (coberturas), no `POST /expenses` para el mismo evento.

## Idempotencia

Los sync de mantenimiento comprueban si el ledger ya refleja la entrada (`maintenanceEntryMatchesExpense`) antes de crear otra fila. Evita duplicados si existió un `POST` manual legacy o un reintento.

## Reportes

- **`maintenanceSpendInPeriod`** (balance y flota): `sumFleetMaintenanceEntryCosts` sobre `fleet_maintenance_entries`, coherente con la tabla de mantenimientos del periodo.
- Totales de **egresos del ledger** en balance siguen siendo la suma de `expenses` (incluye rubros no derivados de bitácora). No mezclar ese total con KPIs que ya usan dominio.

## Al añadir un módulo nuevo

1. Definir tabla/campo de dominio como fuente de verdad del costo o evento.
2. Si debe aparecer en Gastos/calendario, implementar **un** sync en API (o un job explícito), con prueba de idempotencia.
3. Reportes: o bien ledger, o bien dominio — documentar cuál; no sumar ambos para el mismo KPI.
4. App: sin `postExpense` en drawers de dominio sincronizado.