"""One statement of what each role may do, read by the interface and checked against the server.

The enforcement stays where it always was (the checks in registry, workflow, newsroom, core and
compliance). This table only describes it, and tests/test_platform_roles.py probes the real
endpoints so the description cannot drift from the rules.
"""
from fastapi import APIRouter, Depends

from .core import User, current_user

router = APIRouter(tags=["roles"])

PROFILES = {
    "applicant": {
        "label": "Business owner",
        "summary": "Registers an enterprise, keeps its financial records, applies for credit, raises grievances and records consent.",
    },
    "officer": {
        "label": "Loan officer",
        "summary": "Works the review tasks assigned to them on enterprises they are authorised for. Cannot approve decisions, publish templates or answer grievances.",
    },
    "supervisor": {
        "label": "Supervisor",
        "summary": "Oversees the review team: assigns tasks, edits task requirements, publishes workflow templates, completes decision tasks and answers grievances.",
    },
    "compliance": {
        "label": "Compliance officer",
        "summary": "Completes compliance review tasks, records regulatory findings, answers grievances and publishes policy versions.",
    },
    "admin": {
        "label": "Administrator",
        "summary": "Manages staff accounts and enterprise access, sees every enterprise, runs the Data Explorer and has every reviewer permission.",
    },
}

CAPABILITIES = [
    {"id": "see_cases", "label": "See enterprises", "roles": ["officer", "supervisor", "compliance", "admin"],
     "scope": {"officer": "assigned only", "supervisor": "assigned only", "compliance": "assigned only", "admin": "all"}},
    {"id": "edit_records", "label": "Add or edit an enterprise's financial records", "roles": ["applicant", "admin"],
     "scope": {"applicant": "own enterprise", "admin": "any"}},
    {"id": "loan_accounts", "label": "Register loan accounts and record repayments", "roles": ["officer", "supervisor", "compliance", "admin"]},
    {"id": "simulations", "label": "Run model simulations and improvement plans", "roles": ["applicant", "officer", "supervisor", "admin"]},
    {"id": "work_tasks", "label": "Work review tasks", "roles": ["officer", "supervisor", "admin"],
     "scope": {"officer": "tasks assigned to them", "supervisor": "any task", "admin": "any task"}},
    {"id": "assign_tasks", "label": "Assign tasks and edit task requirements", "roles": ["supervisor", "admin"]},
    {"id": "complete_decision", "label": "Complete decision and supervisor tasks", "roles": ["supervisor", "admin"]},
    {"id": "complete_compliance", "label": "Complete compliance review tasks", "roles": ["compliance", "supervisor", "admin"]},
    {"id": "publish_templates", "label": "Publish workflow templates", "roles": ["supervisor", "admin"]},
    {"id": "record_findings", "label": "Record regulatory findings on a task", "roles": ["compliance", "supervisor", "admin"]},
    {"id": "field_visits", "label": "Plan field visits and see regional workload", "roles": ["officer", "supervisor", "compliance", "admin"]},
    {"id": "refresh_sources", "label": "Refresh the official news and indicator sources", "roles": ["officer", "supervisor", "compliance", "admin"]},
    {"id": "raise_grievance", "label": "Raise a grievance and record consent", "roles": ["applicant"]},
    {"id": "review_grievances", "label": "Respond to and resolve grievances", "roles": ["compliance", "supervisor", "admin"]},
    {"id": "publish_policies", "label": "Publish policy versions", "roles": ["compliance", "admin"]},
    {"id": "assign_staff", "label": "Authorise staff for an enterprise", "roles": ["supervisor", "admin"]},
    {"id": "manage_staff", "label": "Create staff accounts", "roles": ["admin"]},
    {"id": "data_explorer", "label": "Use the Data Explorer", "roles": ["admin"]},
]


def can(role: str, capability: str) -> bool:
    return any(item["id"] == capability and role in item["roles"] for item in CAPABILITIES)


@router.get("/roles")
def role_matrix(user: User = Depends(current_user)):
    return {"you": user.role, "profiles": PROFILES, "capabilities": CAPABILITIES}
