ALTER TABLE "escalonamentos_whatsapp"
ADD COLUMN "midiaJanelaInicioEm" TIMESTAMP(3) WITH TIME ZONE,
ADD COLUMN "midiaContador" INTEGER NOT NULL DEFAULT 0;
