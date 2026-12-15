-- Additive only: the currently deployed code ignores these columns.
ALTER TABLE "servicos"
ADD COLUMN "ehAdicional" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "aceitaAdicional" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "agendamentos" ADD COLUMN "servicoAdicionalId" TEXT;

ALTER TABLE "rascunhos_agendamento" ADD COLUMN "servicoAdicionalId" TEXT;

CREATE INDEX "agendamentos_servicoAdicionalId_idx"
ON "agendamentos"("servicoAdicionalId");

CREATE INDEX "rascunhos_agendamento_servicoAdicionalId_idx"
ON "rascunhos_agendamento"("servicoAdicionalId");

ALTER TABLE "agendamentos"
ADD CONSTRAINT "agendamentos_servicoAdicionalId_fkey"
FOREIGN KEY ("servicoAdicionalId") REFERENCES "servicos"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "rascunhos_agendamento"
ADD CONSTRAINT "rascunhos_agendamento_servicoAdicionalId_fkey"
FOREIGN KEY ("servicoAdicionalId") REFERENCES "servicos"("id")
ON DELETE CASCADE ON UPDATE CASCADE;
