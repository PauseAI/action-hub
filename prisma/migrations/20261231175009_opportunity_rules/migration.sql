-- CreateEnum
CREATE TYPE "CountryRegion" AS ENUM ('EUROPE', 'AFRICA', 'AMERICAS', 'ASIA', 'PACIFIC', 'MIDDLE_EAST');

-- CreateEnum
CREATE TYPE "AccessPoint" AS ENUM ('EU', 'COUNCIL_OF_EUROPE', 'UN', 'OECD_GPAI', 'G7_G20', 'AI_SUMMITS', 'AFRICAN_UNION', 'ECOWAS', 'EAC', 'MERCOSUR', 'ASEAN', 'COMMONWEALTH', 'PARLIAMENT', 'GOVERNMENT', 'STANDARDS_BODIES', 'INDUSTRY', 'MEDIA_PUBLIC');

-- AlterEnum
ALTER TYPE "OpportunitySource" ADD VALUE 'SUGGESTION';

-- AlterEnum
ALTER TYPE "OpportunityStatus" ADD VALUE 'DOING_REGIONAL';

-- AlterTable
ALTER TABLE "countries" ADD COLUMN     "region" "CountryRegion";

-- AlterTable
ALTER TABLE "opportunities" ADD COLUMN     "access_points" "AccessPoint"[] DEFAULT ARRAY[]::"AccessPoint"[],
ADD COLUMN     "confirmed_at" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "no_guide_needed" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "shared_draft_planned" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "shared_draft_url" TEXT;

-- AlterTable
ALTER TABLE "opportunity_responses" ADD COLUMN     "link" TEXT;

-- Opportunities added before suggestions existed were confirmed when they were added.
UPDATE "opportunities" SET "confirmed_at" = "created_at";

-- Members of the Council of Europe, such as Turkey and Armenia, are in Europe with Belarus, Kosovo,
-- Russia and Vatican City; members of the African Union, such as Egypt, are in Africa.
UPDATE "countries" SET "region" = 'EUROPE' WHERE "code" IN (
    'Albania', 'Andorra', 'Armenia', 'Austria', 'Azerbaijan', 'Belarus', 'Belgium',
    'Bosnia and Herzegovina', 'Bulgaria', 'Croatia', 'Cyprus', 'Czech Republic', 'Denmark',
    'Estonia', 'Finland', 'France', 'Georgia', 'Germany', 'Greece', 'Hungary', 'Iceland',
    'Ireland', 'Italy', 'Kosovo', 'Latvia', 'Liechtenstein', 'Lithuania', 'Luxembourg', 'Malta',
    'Moldova', 'Monaco', 'Montenegro', 'Netherlands', 'North Macedonia', 'Norway', 'Poland',
    'Portugal', 'Romania', 'Russia', 'San Marino', 'Serbia', 'Slovakia', 'Slovenia', 'Spain',
    'Sweden', 'Switzerland', 'Turkey', 'UK', 'Ukraine', 'Vatican City'
);
UPDATE "countries" SET "region" = 'AFRICA' WHERE "code" IN (
    'Algeria', 'Angola', 'Benin', 'Botswana', 'Burkina Faso', 'Burundi', 'Cabo Verde',
    'Cameroon', 'Central African Republic', 'Chad', 'Comoros', 'Côte d''Ivoire',
    'Democratic Republic of the Congo', 'Djibouti', 'Egypt', 'Equatorial Guinea', 'Eritrea',
    'Eswatini', 'Ethiopia', 'Gabon', 'Gambia', 'Ghana', 'Guinea', 'Guinea-Bissau', 'Kenya',
    'Lesotho', 'Liberia', 'Libya', 'Madagascar', 'Malawi', 'Mali', 'Mauritania', 'Mauritius',
    'Morocco', 'Mozambique', 'Namibia', 'Niger', 'Nigeria', 'Republic of the Congo', 'Rwanda',
    'São Tomé and Príncipe', 'Senegal', 'Seychelles', 'Sierra Leone', 'Somalia', 'South Africa',
    'South Sudan', 'Sudan', 'Tanzania', 'Togo', 'Tunisia', 'Uganda', 'Zambia', 'Zimbabwe'
);
UPDATE "countries" SET "region" = 'AMERICAS' WHERE "code" IN (
    'Antigua and Barbuda', 'Argentina', 'Bahamas', 'Barbados', 'Belize', 'Bolivia', 'Brazil',
    'Canada', 'Chile', 'Colombia', 'Costa Rica', 'Cuba', 'Dominica', 'Dominican Republic',
    'Ecuador', 'El Salvador', 'Grenada', 'Guatemala', 'Guyana', 'Haiti', 'Honduras', 'Jamaica',
    'Mexico', 'Nicaragua', 'Panama', 'Paraguay', 'Peru', 'Saint Kitts and Nevis', 'Saint Lucia',
    'Saint Vincent and the Grenadines', 'Suriname', 'Trinidad and Tobago', 'US', 'Uruguay',
    'Venezuela'
);
UPDATE "countries" SET "region" = 'ASIA' WHERE "code" IN (
    'Afghanistan', 'Bangladesh', 'Bhutan', 'Brunei', 'Cambodia', 'China', 'Hong Kong', 'India',
    'Indonesia', 'Japan', 'Kazakhstan', 'Kyrgyzstan', 'Laos', 'Malaysia', 'Maldives', 'Mongolia',
    'Myanmar', 'Nepal', 'North Korea', 'Pakistan', 'Philippines', 'Singapore', 'South Korea',
    'Sri Lanka', 'Taiwan', 'Tajikistan', 'Thailand', 'Timor-Leste', 'Turkmenistan', 'Uzbekistan',
    'Vietnam'
);
UPDATE "countries" SET "region" = 'PACIFIC' WHERE "code" IN (
    'Australia', 'Fiji', 'Kiribati', 'Marshall Islands', 'Micronesia', 'Nauru', 'New Zealand',
    'Palau', 'Papua New Guinea', 'Samoa', 'Solomon Islands', 'Tonga', 'Tuvalu', 'Vanuatu'
);
UPDATE "countries" SET "region" = 'MIDDLE_EAST' WHERE "code" IN (
    'Bahrain', 'Iran', 'Iraq', 'Israel', 'Jordan', 'Kuwait', 'Lebanon', 'Oman', 'Palestine',
    'Qatar', 'Saudi Arabia', 'Syria', 'United Arab Emirates', 'Yemen'
);
