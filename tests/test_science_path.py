"""The Observatory search path: strict descent, then the cheapest route across a plateau."""
from src.platform_app.science import bridge, descent


def grid(energies, meets=(), infeasible=()):
    rows = []
    for i, line in enumerate(energies):
        for j, e in enumerate(line):
            rows.append(dict(id=f"{i}{j}", i=i, j=j, energy=e, feasible=(i, j) not in infeasible,
                             meets_target=(i, j) in meets, next_id=None, basin_id=None))
    return rows


def test_descent_stalls_on_a_plateau():
    rows = grid([[1.0, 1.0, 1.0], [1.0, 1.0, 1.0], [1.0, 1.0, 0.9]], meets={(2, 2)})
    assert descent(rows, "00") == ["00"]          # no strictly better neighbour


def test_bridge_reaches_the_target_by_the_cheapest_feasible_route():
    rows = grid([[1.0, 5.0, 1.0], [1.0, 5.0, 1.0], [1.0, 1.0, 0.9]], meets={(2, 2)})
    path = bridge(rows, "00", "22")
    assert path == ["10", "20", "21", "22"]       # around the costly column
    assert path[-1] == "22"


def test_bridge_skips_infeasible_cells_and_reports_unreachable_goals():
    rows = grid([[1.0, 1.0], [1.0, 1.0]], meets={(1, 1)}, infeasible={(0, 1), (1, 0)})
    assert bridge(rows, "00", "11") == []
