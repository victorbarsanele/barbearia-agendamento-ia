-- AlterTable
ALTER TABLE "lembretes_agendamento_envios" ADD COLUMN "dataHoraAgendada" TIMESTAMPTZ(3);

-- Registros antigos: assume o horário atual do agendamento.
UPDATE "lembretes_agendamento_envios" l
SET "dataHoraAgendada" = a."dataHoraInicio"
FROM "agendamentos" a
WHERE a."id" = l."agendamentoId";

-- Um lembrete ativo por horário, e não mais por agendamento: remarcar libera novo envio.
DROP INDEX "lembretes_agendamento_envios_agendamentoId_ativo_key";

CREATE UNIQUE INDEX "lembretes_agendamento_envios_agendamentoId_horario_ativo_key"
    ON "lembretes_agendamento_envios"("agendamentoId", "dataHoraAgendada")
    WHERE "status" IN ('PENDENTE', 'ACEITO');
