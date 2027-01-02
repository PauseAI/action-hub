-- CreateTable
CREATE TABLE "country_profiles" (
    "country_code" TEXT NOT NULL,
    "search_languages" TEXT,
    "skip" TEXT,
    "access_points" "AccessPoint"[] DEFAULT ARRAY[]::"AccessPoint"[],
    "targets" TEXT,
    "priorities" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "country_profiles_pkey" PRIMARY KEY ("country_code")
);

-- AddForeignKey
ALTER TABLE "country_profiles" ADD CONSTRAINT "country_profiles_country_code_fkey" FOREIGN KEY ("country_code") REFERENCES "countries"("code") ON DELETE RESTRICT ON UPDATE NO ACTION;

