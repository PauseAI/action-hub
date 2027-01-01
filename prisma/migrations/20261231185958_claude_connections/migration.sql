-- CreateTable
CREATE TABLE "claude_connections" (
    "id" SERIAL NOT NULL,
    "volunteer_id" INTEGER NOT NULL,
    "scopes" TEXT[],
    "code_hash" TEXT NOT NULL,
    "code_expires_at" TIMESTAMP(3) NOT NULL,
    "code_challenge" TEXT NOT NULL,
    "access_token_hash" TEXT,
    "access_expires_at" TIMESTAMP(3),
    "family_hash" TEXT,
    "refresh_token_hash" TEXT,
    "refresh_expires_at" TIMESTAMP(3),
    "spent_refresh_hash" TEXT,
    "renewal_salt" TEXT,
    "refreshed_at" TIMESTAMP(3),
    "approved_until" TIMESTAMP(3) NOT NULL,
    "end_warnings" INTEGER NOT NULL DEFAULT 0,
    "last_used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "claude_connections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "claude_connections_code_hash_key" ON "claude_connections"("code_hash");

-- CreateIndex
CREATE UNIQUE INDEX "claude_connections_access_token_hash_key" ON "claude_connections"("access_token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "claude_connections_family_hash_key" ON "claude_connections"("family_hash");

-- CreateIndex
CREATE INDEX "idx_claude_connections_volunteer" ON "claude_connections"("volunteer_id");

-- AddForeignKey
ALTER TABLE "claude_connections" ADD CONSTRAINT "claude_connections_volunteer_id_fkey" FOREIGN KEY ("volunteer_id") REFERENCES "volunteers"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

