"""Application-only exploration. Existing decision, calibration and recourse code stays intact."""
from datetime import datetime, timezone
from functools import lru_cache
from itertools import product
from typing import Literal
from uuid import UUID, uuid4

import numpy as np
from fastapi import APIRouter, Depends, HTTPException
from starlette.requests import HTTPConnection
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import CheckConstraint, DateTime, Float, ForeignKey, Integer, JSON, String, UniqueConstraint, Uuid, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Mapped, Session, mapped_column

from src.api.schemas import ApplicantFeatures
from src.api.service import ScoringService
from .scoring import get_service
from src.platform_app.core import Base, User, audit, can_access, check_origin, current_user, desktop_account, get_db
from src.recourse_cost import SYNTHETIC_SPEC, normalized_delta, recourse_cost
from src.synthetic_generator import ACTIONABLE_FEATURES, MODEL_FEATURES

router = APIRouter(tags=['optimisation'])
OBJECTIVE_VERSION = 'bounded-recourse-energy-1'
ALGORITHM = 'strict four-neighbour descent + sampled Pareto enumeration'
EPSILON = 1e-10


def new_id() -> str:
    return str(uuid4())


def now() -> datetime:
    return datetime.now(timezone.utc)


def utc(value: datetime) -> datetime:
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


class Optimisation(Base):
    __tablename__ = 'optimisation_experiments'
    id: Mapped[str] = mapped_column(Uuid(as_uuid=False), primary_key=True, default=new_id)
    enterprise_id: Mapped[int] = mapped_column(ForeignKey('enterprises.id'), index=True)
    assessment_id: Mapped[int | None] = mapped_column(ForeignKey('platform_assessments.id'), index=True)
    created_by: Mapped[int] = mapped_column(ForeignKey('platform_users.id'), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    name: Mapped[str] = mapped_column(String(100))
    model_version: Mapped[str] = mapped_column(String(120))
    objective_version: Mapped[str] = mapped_column(String(80))
    target: Mapped[float] = mapped_column(Float)
    threshold: Mapped[float] = mapped_column(Float)
    baseline: Mapped[dict] = mapped_column(JSON)
    baseline_probability: Mapped[float] = mapped_column(Float)
    config: Mapped[dict] = mapped_column(JSON)
    geometry: Mapped[dict] = mapped_column(JSON)
    __table_args__ = (CheckConstraint('target between 0 and 1'), CheckConstraint('threshold between 0 and 1'))


class Candidate(Base):
    __tablename__ = 'optimisation_candidates'
    id: Mapped[str] = mapped_column(Uuid(as_uuid=False), primary_key=True)
    experiment_id: Mapped[str] = mapped_column(ForeignKey('optimisation_experiments.id'), index=True)
    i: Mapped[int] = mapped_column(Integer)
    j: Mapped[int] = mapped_column(Integer)
    probability: Mapped[float] = mapped_column(Float)
    energy: Mapped[float] = mapped_column(Float)
    details: Mapped[dict] = mapped_column(JSON)
    __table_args__ = (
        UniqueConstraint('experiment_id', 'i', 'j'),
        CheckConstraint('probability between 0 and 1'),
        CheckConstraint('energy >= 0'),
    )


class ImprovementPlan(Base):
    __tablename__ = 'optimisation_improvement_plans'
    id: Mapped[str] = mapped_column(Uuid(as_uuid=False), primary_key=True, default=new_id)
    candidate_id: Mapped[str] = mapped_column(ForeignKey('optimisation_candidates.id'), unique=True)
    created_by: Mapped[int] = mapped_column(ForeignKey('platform_users.id'), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    title: Mapped[str] = mapped_column(String(100))
    status: Mapped[str] = mapped_column(String(20), default='planned')
    __table_args__ = (CheckConstraint("status in ('planned','in_progress','completed','cancelled')"),)


class PlanEvent(Base):
    __tablename__ = 'optimisation_plan_events'
    id: Mapped[str] = mapped_column(Uuid(as_uuid=False), primary_key=True, default=new_id)
    plan_id: Mapped[str] = mapped_column(ForeignKey('optimisation_improvement_plans.id'), index=True)
    author_id: Mapped[int] = mapped_column(ForeignKey('platform_users.id'))
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    status: Mapped[str] = mapped_column(String(20))
    note: Mapped[str] = mapped_column(String(500), default='')


class Input(BaseModel):
    model_config = ConfigDict(extra='forbid', allow_inf_nan=False, str_strip_whitespace=True)


class Weights(Input):
    probability: float = Field(4, ge=0, le=100)
    cost: float = Field(.08, ge=0, le=100)
    sparsity: float = Field(.005, ge=0, le=100)
    feasibility: float = Field(1, ge=0, le=100)

    @model_validator(mode='after')
    def some_objective(self):
        if self.probability + self.cost + self.sparsity == 0:
            raise ValueError('Set at least one probability, effort or sparsity weight above zero')
        return self


class Bounds(Input):
    min: float
    max: float


class RunRequest(Input):
    features: ApplicantFeatures | None = None
    assessment_id: int | None = None
    name: str = Field('Counterfactual landscape', min_length=1, max_length=100)
    x: str = 'transaction_frequency'
    y: str = 'recharge_interval_cv'
    resolution: int = Field(15, ge=5, le=31)
    target: float | None = Field(None, ge=0, le=1)
    budget: float = Field(.8, ge=0, le=10)
    max_changes: int = Field(2, ge=1, le=2)
    weights: Weights = Field(default_factory=Weights)
    ranges: dict[str, Bounds] = Field(default_factory=dict, max_length=2)

    @model_validator(mode='after')
    def validate_profile_and_axes(self):
        if (self.features is None) == (self.assessment_id is None):
            raise ValueError('Provide either a saved assessment or a feature snapshot')
        if self.x == self.y or not all(axis in ACTIONABLE_FEATURES for axis in (self.x, self.y)):
            raise ValueError('Choose two distinct actionable features')
        if set(self.ranges) - {self.x, self.y}:
            raise ValueError('Ranges may only be supplied for the two selected features')
        return self


class PlanRequest(Input):
    candidate_id: UUID
    title: str = Field(min_length=1, max_length=100)


class PlanUpdate(Input):
    status: Literal['planned', 'in_progress', 'completed', 'cancelled']
    note: str = Field('', max_length=500)


def axis_values(feature: str, original: float, bounds: Bounds | None, count: int) -> list[float]:
    """Keep the baseline exactly on its grid, with distinct points and fixed limits."""
    meta = SYNTHETIC_SPEC.meta[feature]
    cap = meta['cap_frac'] * (meta['max'] - meta['min'])
    lo = max(meta['min'], original - cap)
    hi = min(meta['max'], original + cap)
    if bounds:
        lo, hi = bounds.min, bounds.max
    if not meta['min'] <= lo <= original <= hi <= meta['max'] or hi - lo < 1e-8:
        raise ValueError(f'{feature}: choose a nonzero range inside model bounds containing the original value')
    values = np.linspace(lo, hi, count)
    if lo < original < hi:
        index = min(count - 2, max(1, int(np.searchsorted(values, original))))
        values = np.r_[np.linspace(lo, original, index + 1)[:-1],
                       np.linspace(original, hi, count - index)]
    return values.tolist()


def objective(probability, target, cost, changed_count, violation, weights: Weights) -> float:
    """Dimensionless. Probability shortfall squared, normalised effort, sparsity and violations."""
    return (
        weights.probability * max(0.0, target - probability) ** 2
        + weights.cost * cost
        + weights.sparsity * changed_count / len(ACTIONABLE_FEATURES)
        + weights.feasibility * violation
    )


def assign_pareto(candidates: list[dict]) -> None:
    feasible = [item for item in candidates if item['feasible']]
    if not feasible:
        return
    values = np.array([[row['cost'], row['changed_count'], -row['probability']] for row in feasible])
    for item, value in zip(feasible, values):
        no_worse = np.all(values <= value, axis=1)
        strictly_better = np.any(values < value, axis=1)
        item['pareto'] = not bool(np.any(no_worse & strictly_better))


def descent(candidates: list[dict], baseline_id: str) -> list[str]:
    """Choose only feasible, strictly lower-energy neighbours, then trace to local minima."""
    by_cell = {(row['i'], row['j']): row for row in candidates if row['feasible']}
    by_id = {row['id']: row for row in by_cell.values()}
    for (i, j), row in by_cell.items():
        neighbours = [by_cell.get(coord) for coord in ((i - 1, j), (i + 1, j), (i, j - 1), (i, j + 1))]
        better = [other for other in neighbours if other and other['energy'] < row['energy'] - EPSILON]
        if better:
            row['next_id'] = min(better, key=lambda v: (v['energy'], v['i'], v['j']))['id']
    for row in sorted(by_cell.values(), key=lambda v: v['energy']):
        row['basin_id'] = by_id[row['next_id']]['basin_id'] if row['next_id'] else row['id']
    trajectory = [baseline_id]
    while by_id[trajectory[-1]]['next_id']:
        trajectory.append(by_id[trajectory[-1]]['next_id'])
    return trajectory


def bridge(candidates: list[dict], start_id: str, goal_id: str) -> list[str]:
    """Cheapest four-neighbour route over feasible cells from `start_id` to `goal_id`
    (Dijkstra; entering a cell costs its energy, ties broken by grid position). Used when the
    strictly-improving descent stalls on a plateau of the calibrated (step-shaped) model before
    reaching the target, so the search path still shows how the target cell is reached.
    Returns the ids after `start_id`, or [] when the goal is not connected."""
    import heapq

    by_cell = {(row['i'], row['j']): row for row in candidates if row['feasible']}
    by_id = {row['id']: row for row in by_cell.values()}
    if start_id not in by_id or goal_id not in by_id:
        return []
    start = (by_id[start_id]['i'], by_id[start_id]['j'])
    goal = (by_id[goal_id]['i'], by_id[goal_id]['j'])
    dist, prev, heap = {start: 0.0}, {}, [(0.0, start)]
    while heap:
        d, cell = heapq.heappop(heap)
        if cell == goal:
            break
        if d > dist.get(cell, float('inf')):
            continue
        i, j = cell
        for nxt in ((i - 1, j), (i + 1, j), (i, j - 1), (i, j + 1)):
            row = by_cell.get(nxt)
            if row is None:
                continue
            nd = d + row['energy'] + EPSILON
            if nd < dist.get(nxt, float('inf')):
                dist[nxt], prev[nxt] = nd, cell
                heapq.heappush(heap, (nd, nxt))
    if goal not in prev:
        return []
    path, cell = [], goal
    while cell != start:
        path.append(by_cell[cell]['id'])
        cell = prev[cell]
    return path[::-1]


def evaluate_grid(req: RunRequest, baseline: dict, svc: ScoringService) -> dict:
    baseline = {key: baseline[key] for key in MODEL_FEATURES}
    threshold = float(svc.thresholds['approve'])
    target = threshold if req.target is None else req.target
    axes = {}
    for key, feature in [('x', req.x), ('y', req.y)]:
        label, unit = SYNTHETIC_SPEC.label(feature)
        axes[key] = dict(feature=feature, label=label, unit=unit,
                         values=axis_values(feature, baseline[feature], req.ranges.get(feature), req.resolution))
    xs, ys = axes['x']['values'], axes['y']['values']
    coordinates = list(product(range(len(ys)), range(len(xs))))
    profiles = [{**baseline, req.x: xs[i], req.y: ys[j]} for j, i in coordinates]
    if list(svc.model.features) != list(MODEL_FEATURES):
        raise RuntimeError('Unexpected served model feature order')
    batch = np.array([[profile[key] for key in MODEL_FEATURES] for profile in profiles])
    probabilities = svc.model.predict_proba(batch)
    baseline_index = coordinates.index((ys.index(baseline[req.y]), xs.index(baseline[req.x])))
    base_p = float(probabilities[baseline_index])
    candidates = []
    for (j, i), profile, scored in zip(coordinates, profiles, probabilities, strict=True):
        p = float(scored)
        cost, _, violations = recourse_cost(baseline, profile)
        changed = [key for key in (req.x, req.y) if abs(profile[key] - baseline[key]) > 1e-9]
        distance = sum(abs(normalized_delta(key, baseline[key], profile[key])) for key in changed)
        if cost > req.budget + EPSILON:
            violations.append('Exceeds normalised intervention budget')
        if len(changed) > req.max_changes:
            violations.append('Exceeds the maximum number of feature changes')
        violation = len(violations)
        candidates.append(dict(id=new_id(), i=i, j=j, features=profile, probability=p,
                               improvement=p - base_p, cost=cost, changed_count=len(changed), distance=distance,
                               violation=violation, violations=violations, feasible=not violation,
                               meets_target=p >= target, energy=objective(p, target, cost, len(changed), violation, req.weights),
                               pareto=False, next_id=None, basin_id=None))
    assign_pareto(candidates)
    baseline_id = candidates[baseline_index]['id']
    trajectory = descent(candidates, baseline_id)
    feasible = [row for row in candidates if row['feasible']]
    key = lambda row: (row['energy'], row['i'], row['j'])
    best = min(feasible, key=key)
    best_target = min((row for row in feasible if row['meets_target']), key=key, default=None)
    # Steps 1..descent_steps go strictly downhill. If that stalls short of the target while a
    # feasible cell meets it, the path continues along the cheapest route to that cell.
    descent_steps = len(trajectory)
    end = next(row for row in candidates if row['id'] == trajectory[-1])
    if best_target and not end['meets_target']:
        trajectory = trajectory + bridge(candidates, trajectory[-1], best_target['id'])
    return dict(target=target, threshold=threshold, baseline_probability=base_p, axes=axes,
                candidates=candidates, trajectory=trajectory, descent_steps=descent_steps, baseline_id=baseline_id,
                best_id=best['id'], best_target_id=best_target['id'] if best_target else None)


def run_summary(run: Optimisation) -> dict:
    return dict(id=run.id, name=run.name, enterprise_id=run.enterprise_id, assessment_id=run.assessment_id,
                created_at=utc(run.created_at), model_version=run.model_version, objective_version=run.objective_version,
                target=run.target, threshold=run.threshold, baseline_probability=run.baseline_probability)


def load_run(db: Session, user: User, run_id: UUID) -> Optimisation:
    run = db.get(Optimisation, str(run_id))
    if not run:
        raise HTTPException(404, 'Optimisation run not found')
    can_access(db, user, run.enterprise_id)
    return run


def full_run(run: Optimisation, candidates: list[dict]) -> dict:
    return {**run_summary(run), **run.geometry, 'baseline': run.baseline, 'config': run.config,
            'algorithm': ALGORITHM, 'candidates': candidates,
            'constraints': constraints(run),
            'interpretation': 'Local synthetic-model exploration. Effort is dimensionless and rises with the weighted fraction of each feature range changed. Basins use strictly improving four-neighbour descent; the search path follows that descent and, if it stalls on a flat stretch before the target, the cheapest feasible route to the best cell that meets the target. Pareto results apply only to the feasible sampled grid.'}



def constraints(run: Optimisation) -> list[dict]:
    return [dict(feature=field, original=run.baseline[field], label=SYNTHETIC_SPEC.label(field)[0],
                 unit=SYNTHETIC_SPEC.label(field)[1], min=SYNTHETIC_SPEC.meta[field]['min'],
                 max=SYNTHETIC_SPEC.meta[field]['max'], actionable=field in (run.config['x'], run.config['y']),
                 cap_frac=SYNTHETIC_SPEC.meta[field]['cap_frac'], weight=SYNTHETIC_SPEC.meta[field]['weight'],
                 direction=SYNTHETIC_SPEC.direction.get(field, 0)) for field in MODEL_FEATURES]

def require_writer(user: User):
    if user.role not in {'applicant', 'officer', 'supervisor', 'admin'}:
        raise HTTPException(403, 'This role cannot change optimisation or improvement records')


@router.post('/enterprises/{enterprise_id}/optimisations', status_code=201)
def create_run(enterprise_id: int, req: RunRequest, user: User = Depends(current_user),
               db: Session = Depends(get_db), svc: ScoringService = Depends(get_service)):
    can_access(db, user, enterprise_id)
    require_writer(user)
    if req.assessment_id is not None:
        from src.platform_app.registry import Assessment
        assessment = db.scalar(select(Assessment).where(Assessment.id == req.assessment_id,
                                                        Assessment.enterprise_id == enterprise_id))
        if not assessment:
            raise HTTPException(404, 'Assessment not found')
        baseline = ApplicantFeatures.model_validate(assessment.features).model_dump(exclude={'age'})
        if assessment.result.get('model_version') != svc.version:
            raise HTTPException(409, 'This assessment was made with a different model version. Create a new assessment first.')
    else:
        baseline = req.features.model_dump(exclude={'age'})
    try:
        run_data = evaluate_grid(req, baseline, svc)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    candidates = run_data.pop('candidates')
    run = Optimisation(enterprise_id=enterprise_id, assessment_id=req.assessment_id, created_by=user.id, name=req.name,
                       baseline=baseline, model_version=svc.version, objective_version=OBJECTIVE_VERSION,
                       config=req.model_dump(exclude={'features'}),
                       target=run_data.pop('target'), threshold=run_data.pop('threshold'),
                       baseline_probability=run_data.pop('baseline_probability'), geometry=run_data)
    db.add(run)
    db.flush()
    db.add_all([Candidate(id=row['id'], experiment_id=run.id, i=row['i'], j=row['j'],
                          probability=row['probability'], energy=row['energy'], details=row) for row in candidates])
    audit(db, user, 'optimisation_created', 'optimisation', run.id, enterprise_id)
    db.commit()
    return full_run(run, candidates)


@router.get('/enterprises/{enterprise_id}/optimisations')
def list_runs(enterprise_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    can_access(db, user, enterprise_id)
    runs = db.scalars(select(Optimisation).where(Optimisation.enterprise_id == enterprise_id)
                      .order_by(Optimisation.created_at.desc()).limit(50))
    return [run_summary(run) for run in runs]


@router.get('/optimisations/{run_id}')
def read_run(run_id: UUID, user: User = Depends(current_user), db: Session = Depends(get_db)):
    run = load_run(db, user, run_id)
    candidates = db.scalars(select(Candidate).where(Candidate.experiment_id == run.id)
                            .order_by(Candidate.j, Candidate.i))
    return full_run(run, [record.details for record in candidates])


def plan_summary(plan: ImprovementPlan, candidate: Candidate, run: Optimisation) -> dict:
    changes = [{'feature': field, 'from': run.baseline[field], 'to': candidate.details['features'][field],
                'label': SYNTHETIC_SPEC.label(field)[0], 'unit': SYNTHETIC_SPEC.label(field)[1]}
               for field in (run.config['x'], run.config['y'])
               if abs(run.baseline[field] - candidate.details['features'][field]) > 1e-9]
    return dict(id=plan.id, title=plan.title, candidate_id=candidate.id, optimisation_id=run.id,
                status=plan.status, created_at=utc(plan.created_at), target=run.target, probability=candidate.probability,
                model_version=run.model_version, cost=candidate.details['cost'], changes=changes)


@router.post('/optimisations/{run_id}/plans', status_code=201)
def create_plan(run_id: UUID, req: PlanRequest, user: User = Depends(current_user), db: Session = Depends(get_db)):
    run = load_run(db, user, run_id)
    require_writer(user)
    candidate = db.scalar(select(Candidate).where(Candidate.id == str(req.candidate_id), Candidate.experiment_id == run.id))
    if not candidate:
        raise HTTPException(404, 'Candidate not found')
    if not candidate.details['feasible'] or not candidate.details['meets_target'] or not candidate.details['changed_count']:
        raise HTTPException(422, 'A plan needs a feasible feature change that reaches the selected probability target')
    existing = db.scalar(select(ImprovementPlan).where(ImprovementPlan.candidate_id == candidate.id))
    if existing:
        return plan_summary(existing, candidate, run)
    plan = ImprovementPlan(candidate_id=candidate.id, title=req.title, created_by=user.id)
    db.add(plan)
    try:
        db.flush()
        db.add(PlanEvent(plan_id=plan.id, author_id=user.id, status='planned'))
        audit(db, user, 'improvement_plan_created', 'optimisation_plan', plan.id, run.enterprise_id)
        db.commit()
    except IntegrityError:
        db.rollback()
        plan = db.scalar(select(ImprovementPlan).where(ImprovementPlan.candidate_id == candidate.id))
        if not plan:
            raise
    return plan_summary(plan, candidate, run)


def plans_query():
    return (select(ImprovementPlan, Candidate, Optimisation).join(Candidate, Candidate.id == ImprovementPlan.candidate_id)
            .join(Optimisation, Optimisation.id == Candidate.experiment_id))


@router.get('/enterprises/{enterprise_id}/improvement-plans')
def list_plans(enterprise_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    can_access(db, user, enterprise_id)
    rows = db.execute(plans_query().where(Optimisation.enterprise_id == enterprise_id)
                      .order_by(ImprovementPlan.created_at.desc()).limit(100))
    return [plan_summary(*row) for row in rows]


@router.patch('/improvement-plans/{plan_id}')
def progress(plan_id: UUID, req: PlanUpdate, user: User = Depends(current_user), db: Session = Depends(get_db)):
    row = db.execute(plans_query().where(ImprovementPlan.id == str(plan_id))).first()
    if not row:
        raise HTTPException(404, 'Improvement plan not found')
    plan, candidate, run = row
    can_access(db, user, run.enterprise_id)
    require_writer(user)
    transitions = {'planned': {'in_progress', 'cancelled'}, 'in_progress': {'completed', 'cancelled'},
                   'completed': set(), 'cancelled': set()}
    if req.status not in transitions[plan.status]:
        raise HTTPException(409, 'That transition is unavailable for the current plan status')
    result = db.execute(update(ImprovementPlan).where(ImprovementPlan.id == plan.id, ImprovementPlan.status == plan.status)
                        .values(status=req.status))
    if not result.rowcount:
        raise HTTPException(409, 'The plan changed concurrently. Reload its current state.')
    db.add(PlanEvent(plan_id=plan.id, author_id=user.id, status=req.status, note=req.note))
    audit(db, user, 'improvement_plan_progress', 'optimisation_plan', plan.id, run.enterprise_id)
    db.commit()
    return plan_summary(plan, candidate, run)


@router.get('/improvement-plans/{plan_id}')
def read_plan(plan_id: UUID, user: User = Depends(current_user), db: Session = Depends(get_db)):
    row = db.execute(plans_query().where(ImprovementPlan.id == str(plan_id))).first()
    if not row:
        raise HTTPException(404, 'Improvement plan not found')
    plan, candidate, run = row
    can_access(db, user, run.enterprise_id)
    events = db.scalars(select(PlanEvent).where(PlanEvent.plan_id == plan.id)
                        .order_by(PlanEvent.occurred_at.asc()))
    return {**plan_summary(plan, candidate, run), 'history': [dict(status=e.status, note=e.note,
                                                                occurred_at=utc(e.occurred_at)) for e in events]}


FEATURE_SPACE_SEED = 1127
FEATURE_SPACE_SIZE = 600


@lru_cache(maxsize=1)
def reference_projection(svc: ScoringService):
    """Fit PCA and the local-support reference only on a separate synthetic snapshot."""
    from sklearn.decomposition import PCA
    from sklearn.neighbors import NearestNeighbors
    from sklearn.preprocessing import StandardScaler
    from src.pipeline import generate

    frame = generate(seed=FEATURE_SPACE_SEED, n=FEATURE_SPACE_SIZE)
    data = frame[MODEL_FEATURES].to_numpy()
    scale = StandardScaler().fit(data)
    scaled = scale.transform(data)
    pca = PCA(n_components=3, svd_solver='full').fit(scaled)
    projected = pca.transform(scaled)
    support = NearestNeighbors().fit(scaled)
    reference_distances = support.kneighbors(n_neighbors=10)[0][:, -1]
    limit = float(np.quantile(reference_distances, .95))
    probabilities = svc.model.predict_proba(data)
    points = [dict(id=i, coordinates=coords.tolist(), probability=float(p),
                   observed=int(y) if np.isfinite(y) else None, support_distance=float(d))
              for i, (coords, p, y, d) in enumerate(zip(projected, probabilities, frame['Y'], reference_distances))]
    return scale, pca, support, limit, points


@router.post('/observatory/explore')
def explore_surface(req: RunRequest, connection: HTTPConnection,
                    db: Session = Depends(get_db), svc: ScoringService = Depends(get_service)):
    """Stateless 3D energy and repayment surface exploration for researchers or preview mode."""
    check_origin(connection)
    desktop_account(db, connection)
    if req.features is None:
        raise HTTPException(422, 'Provide feature values to explore the surface')
    baseline = req.features.model_dump(exclude={'age'})
    try:
        run_data = evaluate_grid(req, baseline, svc)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    return {
        'id': f'explore-{new_id()}',
        'name': req.name,
        'enterprise_id': 0,
        'assessment_id': None,
        'created_at': utc(now()),
        'model_version': svc.version,
        'objective_version': OBJECTIVE_VERSION,
        'target': run_data.pop('target'),
        'threshold': run_data.pop('threshold'),
        'baseline_probability': run_data.pop('baseline_probability'),
        **run_data,
        'baseline': baseline,
        'config': req.model_dump(exclude={'features'}),
        'algorithm': ALGORITHM,
        'constraints': [
            dict(feature=field, original=baseline[field], label=SYNTHETIC_SPEC.label(field)[0],
                 unit=SYNTHETIC_SPEC.label(field)[1], min=SYNTHETIC_SPEC.meta[field]['min'],
                 max=SYNTHETIC_SPEC.meta[field]['max'], actionable=field in (req.x, req.y),
                 cap_frac=SYNTHETIC_SPEC.meta[field]['cap_frac'], weight=SYNTHETIC_SPEC.meta[field]['weight'],
                 direction=SYNTHETIC_SPEC.direction.get(field, 0))
            for field in MODEL_FEATURES
        ],
        'interpretation': 'Stateless synthetic-model exploration on the served calibrated model.',
    }


@router.post('/feature-space')
def feature_space(features: ApplicantFeatures, connection: HTTPConnection,
                  db: Session = Depends(get_db), svc: ScoringService = Depends(get_service)):
    check_origin(connection)
    desktop_account(db, connection)
    scale, pca, support, limit, points = reference_projection(svc)
    baseline = features.model_dump()
    scaled = scale.transform([[baseline[k] for k in MODEL_FEATURES]])
    nearest = support.kneighbors(scaled, n_neighbors=10)
    distance = float(nearest[0][0, -1])
    return dict(seed=FEATURE_SPACE_SEED, features=MODEL_FEATURES, model_version=svc.version,
                explained_variance_ratio=pca.explained_variance_ratio_.tolist(),
                loadings=pca.components_.tolist(), center=scale.mean_.tolist(), scale=scale.scale_.tolist(),
                support_cutoff=limit, points=points, profile=dict(coordinates=pca.transform(scaled)[0].tolist(),
                    probability=svc.model.predict_one(baseline), support_distance=distance,
                    low_support=distance > limit, neighbours=nearest[1][0].tolist()),
                interpretation='Axes are dimensionless standardized principal components, not original financial features. '
                'Neighbours and local support are measured in the full seven-feature standardized synthetic space.')
