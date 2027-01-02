ALTER TABLE "clients" ADD COLUMN "image" TEXT;

CREATE TABLE "client_pins" (
    "userId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "client_pins_pkey" PRIMARY KEY ("userId", "clientId"),
    CONSTRAINT "client_pins_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "client_pins_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "client_pins_clientId_idx" ON "client_pins"("clientId");
