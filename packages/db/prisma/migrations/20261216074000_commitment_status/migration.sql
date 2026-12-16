ALTER TABLE important_points ADD COLUMN "commitmentStatus" TEXT
CHECK ("commitmentStatus" IN ('tentative','confirmed','contradicted','superseded'));
