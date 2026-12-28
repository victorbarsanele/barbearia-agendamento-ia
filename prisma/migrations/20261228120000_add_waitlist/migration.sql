◇ injected env (24) from .env // tip: ⌘ override existing { override: true }
-- CreateEnum
CREATE TYPE "PeriodoFilaEspera" AS ENUM ('MANHA', 'TARDE', 'NOITE', 'QUALQUER');

-- CreateEnum
CREATE TYPE "StatusEntradaFilaEspera" AS ENUM ('ATIVA', 'ATENDIDA', 'SAIU', 'REMOVIDA', 'EXPIRADA');

-- CreateEnum
CREATE TYPE "StatusVagaFilaEspera" AS ENUM ('ABERTA', 'ENCERRADA');

-- CreateEnum
CREATE TYPE "StatusOfertaFilaEspera" AS ENUM ('ABERTA', 'ESCOLHENDO_TROCA', 'CONFIRMANDO', 'ACEITA', 'RECUSADA', 'EXPIRADA', 'FALHOU');

-- CreateTable
CREATE TABLE "fila_espera_entradas" (
    "id" TEXT NOT NULL,
    "telefone" TEXT NOT NULL,
    "nomeCliente" TEXT NOT NULL,
    "servicoId" TEXT NOT NULL,
    "servicoAdicionalId" TEXT,
    "data" DATE NOT NULL,
    "periodo" "PeriodoFilaEspera" NOT NULL,
    "status" "StatusEntradaFilaEspera" NOT NULL DEFAULT 'ATIVA',
    "ofertasIgnoradas" INTEGER NOT NULL DEFAULT 0,
    "criadoEm" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizadoEm" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "fila_espera_entradas_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fila_espera_vagas" (
    "id" TEXT NOT NULL,
    "inicio" TIMESTAMPTZ(3) NOT NULL,
    "fim" TIMESTAMPTZ(3) NOT NULL,
    "status" "StatusVagaFilaEspera" NOT NULL DEFAULT 'ABERTA',
    "criadoEm" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fila_espera_vagas_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fila_espera_ofertas" (
    "id" TEXT NOT NULL,
    "vagaId" TEXT NOT NULL,
    "entradaId" TEXT NOT NULL,
    "inicio" TIMESTAMPTZ(3) NOT NULL,
    "fim" TIMESTAMPTZ(3) NOT NULL,
    "status" "StatusOfertaFilaEspera" NOT NULL DEFAULT 'ABERTA',
    "expiraEm" TIMESTAMPTZ(3) NOT NULL,
    "providerMessageId" TEXT,
    "criadoEm" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizadoEm" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "fila_espera_ofertas_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "fila_espera_entradas_status_data_criadoEm_idx" ON "fila_espera_entradas"("status", "data", "criadoEm");

-- CreateIndex
CREATE INDEX "fila_espera_entradas_telefone_status_idx" ON "fila_espera_entradas"("telefone", "status");

-- CreateIndex
CREATE INDEX "fila_espera_entradas_servicoId_idx" ON "fila_espera_entradas"("servicoId");

-- CreateIndex
CREATE INDEX "fila_espera_entradas_servicoAdicionalId_idx" ON "fila_espera_entradas"("servicoAdicionalId");

-- CreateIndex
CREATE INDEX "fila_espera_vagas_status_inicio_idx" ON "fila_espera_vagas"("status", "inicio");

-- CreateIndex
CREATE INDEX "fila_espera_ofertas_entradaId_idx" ON "fila_espera_ofertas"("entradaId");

-- CreateIndex
CREATE INDEX "fila_espera_ofertas_status_expiraEm_idx" ON "fila_espera_ofertas"("status", "expiraEm");

-- CreateIndex
CREATE UNIQUE INDEX "fila_espera_ofertas_vagaId_entradaId_key" ON "fila_espera_ofertas"("vagaId", "entradaId");

-- AddForeignKey
ALTER TABLE "fila_espera_entradas" ADD CONSTRAINT "fila_espera_entradas_servicoId_fkey" FOREIGN KEY ("servicoId") REFERENCES "servicos"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fila_espera_entradas" ADD CONSTRAINT "fila_espera_entradas_servicoAdicionalId_fkey" FOREIGN KEY ("servicoAdicionalId") REFERENCES "servicos"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fila_espera_ofertas" ADD CONSTRAINT "fila_espera_ofertas_vagaId_fkey" FOREIGN KEY ("vagaId") REFERENCES "fila_espera_vagas"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fila_espera_ofertas" ADD CONSTRAINT "fila_espera_ofertas_entradaId_fkey" FOREIGN KEY ("entradaId") REFERENCES "fila_espera_entradas"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Prisma does not model partial indexes, so these are created manually.
CREATE UNIQUE INDEX "fila_espera_entradas_ativa_key"
    ON "fila_espera_entradas"("telefone", "data", "servicoId")
    WHERE "status" = 'ATIVA';

CREATE UNIQUE INDEX "fila_espera_ofertas_vaga_em_aberto_key"
    ON "fila_espera_ofertas"("vagaId")
    WHERE "status" IN ('ABERTA', 'ESCOLHENDO_TROCA', 'CONFIRMANDO');

CREATE UNIQUE INDEX "fila_espera_ofertas_entrada_em_aberto_key"
    ON "fila_espera_ofertas"("entradaId")
    WHERE "status" IN ('ABERTA', 'ESCOLHENDO_TROCA', 'CONFIRMANDO');
