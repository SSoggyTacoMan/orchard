-- DropIndex
DROP INDEX "organization_invitations_organization_id_email_key";

-- CreateIndex
CREATE UNIQUE INDEX "organization_invitations_organization_id_email_project_id_key" ON "organization_invitations"("organization_id", "email", "project_id");

