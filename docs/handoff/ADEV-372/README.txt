Files for ADEV-372 the Agent CI app could not push (no workflows permission). A person with that permission runs:
  git mv docs/handoff/ADEV-372/agent-security-review.yml.txt .github/workflows/agent-security-review.yml
  git mv docs/handoff/ADEV-372/agent-security-review-workflow.test.ts.txt tests/rules/agent-security-review-workflow.test.ts
then deletes this directory. predeploy was green with both in place.
