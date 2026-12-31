-- ADEV-1581: an invitation to a project (docs/specs/PROJECT_MEMBERSHIP.md). Additive: no row changes.
ALTER TYPE "InvitationType" ADD VALUE IF NOT EXISTS 'PROJECT_SHARING';
