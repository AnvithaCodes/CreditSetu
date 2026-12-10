"""Review DAG behaviour: dependencies, revision fencing, roles and peer review."""
import uuid

import pytest


def create_workflow(c, key="supervisor", submission_key=None, **overrides):
    body = {
        "enterprise_id": c.enterprise_id,
        "title": "Working capital for festive stock",
        "requested_amount": "150000.00",
        "tenure_months": 18,
        "purpose": "Inventory and supplier payments",
        "financing_category": "working_capital",
        "justification": "Seasonal stock build for the festive quarter.",
        "repayment_source": "Monthly counter and UPI collections",
        "allocations": [{"purpose": "Festive stock", "amount": "100000.00"}],
        "submission_key": submission_key or str(uuid.uuid4()),
    }
    body.update(overrides)
    c.login_as(key)
    response = c.post("/api/platform/workflows", json=body)
    assert response.status_code == 201, response.text
    return response.json()


def task_of(workflow, task_type):
    return next(task for task in workflow["tasks"] if task["task_type"] == task_type)


def patch(c, key, workflow, action):
    c.login_as(key)
    response = c.patch(
        f"/api/platform/workflows/{workflow['id']}",
        json={"version": workflow["version"], **action},
    )
    return response


def complete(c, key, workflow, task_type):
    task = task_of(workflow, task_type)
    response = patch(
        c,
        key,
        workflow,
        {"op": "update_task", "task_id": task["id"], "task": {"status": "completed"}},
    )
    assert response.status_code == 200, (task_type, response.text[:400])
    return response.json()


def test_create_builds_the_default_review_dag(platform_client):
    c = platform_client
    workflow = create_workflow(c)
    assert workflow["internal"] is True
    assert workflow["status"] == "submitted"
    assert workflow["version"] == 1
    assert len(workflow["tasks"]) == 6
    assert len(workflow["edges"]) == 6
    assert {task["task_type"] for task in workflow["tasks"]} == {
        "intake",
        "financial",
        "document",
        "assessment",
        "compliance",
        "decision",
    }
    assert workflow["progress"] == 0
    assert len(workflow["topological_order"]) == 6
    assert workflow["topological_order"][0] == task_of(workflow, "intake")["id"]
    # Longest path: intake (1) -> financial (2) -> assessment (3) -> decision (1).
    assert workflow["estimated_duration"] == 7
    assert {person["role"] for person in workflow["people"]} >= {
        "admin",
        "supervisor",
        "compliance",
        "officer",
    }
    assert workflow["events"][-1]["op"] == "submit"


def test_submission_key_is_idempotent_and_bound_to_its_data(platform_client):
    c = platform_client
    key = str(uuid.uuid4())
    first = create_workflow(c, submission_key=key)
    second = create_workflow(c, submission_key=key)
    assert first["id"] == second["id"]
    c.login_as("supervisor")
    conflict = c.post(
        "/api/platform/workflows",
        json={
            "enterprise_id": c.enterprise_id,
            "title": "Different title",
            "requested_amount": "150000.00",
            "tenure_months": 18,
            "purpose": "Inventory and supplier payments",
            "financing_category": "working_capital",
            "justification": "Seasonal stock build for the festive quarter.",
            "repayment_source": "Monthly counter and UPI collections",
            "allocations": [{"purpose": "Festive stock", "amount": "100000.00"}],
            "submission_key": key,
        },
    )
    assert conflict.status_code == 409
    assert create_workflow(c)["id"] != first["id"]


def test_dependencies_and_revision_fencing(platform_client):
    c = platform_client
    workflow = create_workflow(c)

    decision = task_of(workflow, "decision")
    blocked = patch(
        c,
        "supervisor",
        workflow,
        {"op": "update_task", "task_id": decision["id"], "task": {"status": "completed"}},
    )
    assert blocked.status_code == 409

    financial = task_of(workflow, "financial")
    assert patch(
        c,
        "officer",
        workflow,
        {"op": "update_task", "task_id": financial["id"], "task": {"status": "completed"}},
    ).status_code == 409

    after_intake = complete(c, "officer", workflow, "intake")
    assert after_intake["version"] == 2
    assert after_intake["status"] == "in_review"

    # The revision consumed by the previous edit cannot be replayed.
    stale = patch(
        c,
        "officer",
        workflow,
        {"op": "update_task", "task_id": financial["id"], "task": {"status": "completed"}},
    )
    assert stale.status_code == 409

    workflow = after_intake
    for task_type in ("financial", "document", "assessment"):
        workflow = complete(c, "officer", workflow, task_type)
    for task in workflow["tasks"]:
        if task["task_type"] in {"intake", "financial", "document", "assessment"}:
            assert task["status"] == "completed"
    assert workflow["progress"] == pytest.approx(4 / 6)


def test_dependency_edits_reject_cycles_and_duplicates(platform_client):
    c = platform_client
    workflow = create_workflow(c)
    intake = task_of(workflow, "intake")
    financial = task_of(workflow, "financial")
    decision = task_of(workflow, "decision")

    duplicate = patch(
        c,
        "supervisor",
        workflow,
        {"op": "add_edge", "source": intake["id"], "target": financial["id"]},
    )
    assert duplicate.status_code == 409

    cycle = patch(
        c,
        "supervisor",
        workflow,
        {"op": "add_edge", "source": decision["id"], "target": intake["id"]},
    )
    assert cycle.status_code == 422
    assert "cycle" in cycle.text.lower()


def test_insert_and_move_tasks(platform_client):
    c = platform_client
    workflow = create_workflow(c)
    intake = task_of(workflow, "intake")
    financial = task_of(workflow, "financial")
    edge = next(
        edge
        for edge in workflow["edges"]
        if edge["source"] == intake["id"] and edge["target"] == financial["id"]
    )
    inserted = patch(
        c,
        "supervisor",
        workflow,
        {
            "op": "insert_task",
            "edge_id": edge["id"],
            "task": {
                "title": "Extra document check",
                "task_type": "custom",
                "estimated_duration": 1,
            },
        },
    )
    assert inserted.status_code == 200, inserted.text
    snapshot = inserted.json()
    assert len(snapshot["tasks"]) == 7
    extra = next(task for task in snapshot["tasks"] if task["title"] == "Extra document check")
    assert extra["x"] is not None and extra["y"] is not None

    moved = patch(
        c,
        "supervisor",
        snapshot,
        {"op": "layout", "task_id": extra["id"], "x": 400, "y": 120},
    )
    assert moved.status_code == 200, moved.text
    moved_task = next(task for task in moved.json()["tasks"] if task["id"] == extra["id"])
    assert (moved_task["x"], moved_task["y"]) == (400.0, 120.0)


def test_completion_roles_and_final_signoff(platform_client):
    c = platform_client
    workflow = create_workflow(c)
    for task_type in ("intake", "financial", "document", "assessment"):
        workflow = complete(c, "officer", workflow, task_type)

    # Compliance and the final human review have their own restricted roles.
    compliance_task = task_of(workflow, "compliance")
    assert patch(
        c,
        "officer",
        workflow,
        {
            "op": "update_task",
            "task_id": compliance_task["id"],
            "task": {"status": "completed"},
        },
    ).status_code == 403
    workflow = complete(c, "compliance", workflow, "compliance")

    decision = task_of(workflow, "decision")
    assert patch(
        c,
        "compliance",
        workflow,
        {"op": "update_task", "task_id": decision["id"], "task": {"status": "completed"}},
    ).status_code == 403
    workflow = complete(c, "supervisor", workflow, "decision")
    assert workflow["status"] == "review_complete"
    assert workflow["progress"] == 1
    assert workflow["completed_at"]

    # A closed review accepts discussion but no further task edits.
    assert patch(
        c,
        "supervisor",
        workflow,
        {"op": "create_task", "task": {"title": "Post-close work", "task_type": "custom"}},
    ).status_code == 409
    comment = patch(
        c,
        "supervisor",
        workflow,
        {"op": "comment", "body": "Signoff recorded for the file."},
    )
    assert comment.status_code == 200
    assert comment.json()["messages"][-1]["body"] == "Signoff recorded for the file."


def test_assignee_rules(platform_client):
    c = platform_client
    workflow = create_workflow(c)
    officer_id = c.profile_id("officer")
    compliance_id = c.profile_id("compliance")

    # An ordinary officer cannot assign to somebody else.
    assert patch(
        c,
        "officer",
        workflow,
        {
            "op": "create_task",
            "task": {
                "title": "Assigned elsewhere",
                "task_type": "custom",
                "assigned_officer_id": compliance_id,
            },
        },
    ).status_code == 403

    assigned = patch(
        c,
        "supervisor",
        workflow,
        {
            "op": "create_task",
            "task": {
                "title": "Assigned compliance review",
                "task_type": "custom",
                "assigned_officer_id": compliance_id,
            },
        },
    )
    assert assigned.status_code == 200, assigned.text
    snapshot = assigned.json()
    task = next(item for item in snapshot["tasks"] if item["title"] == "Assigned compliance review")
    assert task["assigned_officer_id"] == compliance_id

    # Only the assignee (or a supervisor) may edit the task.
    assert patch(
        c,
        "officer",
        snapshot,
        {"op": "update_task", "task_id": task["id"], "task": {"status": "in_progress"}},
    ).status_code == 403

    reassigned = patch(
        c,
        "supervisor",
        snapshot,
        {
            "op": "update_task",
            "task_id": task["id"],
            "task": {"assigned_officer_id": officer_id},
        },
    )
    assert reassigned.status_code == 200, reassigned.text
    next_snapshot = reassigned.json()
    assert patch(
        c,
        "officer",
        next_snapshot,
        {"op": "update_task", "task_id": task["id"], "task": {"status": "in_progress"}},
    ).status_code == 200


def test_peer_review_is_required_before_completion(platform_client):
    c = platform_client
    workflow = create_workflow(c)
    officer_id = c.profile_id("officer")
    compliance_id = c.profile_id("compliance")

    created = patch(
        c,
        "supervisor",
        workflow,
        {
            "op": "create_task",
            "task": {
                "title": "Independent peer review",
                "task_type": "peer_review",
                "assigned_officer_id": officer_id,
            },
        },
    )
    assert created.status_code == 200, created.text
    snapshot = created.json()
    task = next(item for item in snapshot["tasks"] if item["title"] == "Independent peer review")

    early = patch(
        c,
        "supervisor",
        snapshot,
        {"op": "update_task", "task_id": task["id"], "task": {"status": "completed"}},
    )
    assert early.status_code == 409
    assert "peer review" in early.text.lower()

    requested = patch(
        c,
        "supervisor",
        snapshot,
        {
            "op": "request_review",
            "task_id": task["id"],
            "reviewer_id": compliance_id,
            "body": "Please check the document trail.",
        },
    )
    assert requested.status_code == 200, requested.text
    snapshot = requested.json()
    review = snapshot["peer_reviews"][0]

    responded = patch(
        c,
        "compliance",
        snapshot,
        {
            "op": "submit_review",
            "review_id": review["id"],
            "body": "Document trail is complete.",
            "recommendation": "proceed",
        },
    )
    assert responded.status_code == 200, responded.text
    assert responded.json()["peer_reviews"][0]["recommendation"] == "proceed"

    completed = patch(
        c,
        "supervisor",
        responded.json(),
        {"op": "update_task", "task_id": task["id"], "task": {"status": "completed"}},
    )
    assert completed.status_code == 200, completed.text


def test_workflow_template_versions(platform_client):
    c = platform_client
    workflow = create_workflow(c)
    body = {"workflow_id": workflow["id"], "name": "Seasonal working capital"}
    assert patch(
        c,
        "officer",
        workflow,
        {"op": "comment", "body": "Unused"},
    ).status_code == 200
    c.login_as("officer")
    assert c.post("/api/platform/workflow-templates", json=body).status_code == 403
    c.login_as("supervisor")
    first = c.post("/api/platform/workflow-templates", json=body)
    assert first.status_code == 201, first.text
    assert first.json()["version"] == 1
    second = c.post("/api/platform/workflow-templates", json=body)
    assert second.status_code == 201, second.text
    assert second.json()["version"] == 2
    listed = c.get(
        f"/api/platform/workflow-templates?enterprise_id={c.enterprise_id}"
    )
    assert listed.status_code == 200
    assert {row["version"] for row in listed.json()} == {1, 2}


def test_workflow_live_socket_accepts_the_bearer_subprotocol(platform_client, monkeypatch):
    """The Android app (token mode) can't send an Authorization header on a WebSocket: it offers
    `bearer, <access token>` as subprotocols. The server authenticates with it and echoes "bearer";
    without it (and with no cookie) the socket is refused."""
    from starlette.websockets import WebSocketDisconnect

    from src import security
    from src.platform_app import core, workflow as workflow_module

    # The socket opens its own session through the name workflow.py imported.
    monkeypatch.setattr(workflow_module, "SessionLocal", core.SessionLocal)
    c = platform_client
    workflow = create_workflow(c)
    token = security.access_token(c.users["supervisor"])
    c.cookies.clear()
    url = f"/api/platform/workflows/{workflow['id']}/live"
    with c.websocket_connect(url, subprotocols=["bearer", token]) as socket:
        assert socket.accepted_subprotocol == "bearer"
        assert socket.receive_json()["id"] == workflow["id"]
    with pytest.raises(WebSocketDisconnect):
        with c.websocket_connect(url) as socket:
            socket.receive_json()
    with pytest.raises(WebSocketDisconnect):
        with c.websocket_connect(url, subprotocols=["bearer", "not-a-token"]) as socket:
            socket.receive_json()
