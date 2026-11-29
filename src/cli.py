"""
CreditSetu -- one entry point for the whole pipeline

    python -m src.cli reproduce          # train + experiments + figures + summary (~8 min)
    python -m src.cli reproduce --quick  # smoke version (~2 min)
    python -m src.cli train | experiments [--quick] | plots | report | validate-generator | init-db
    python -m src.cli validate [--no-fail]   # check every published claim against results.json
    python -m src.cli serve              # API + built dashboard on http://127.0.0.1:8000
"""

import argparse
import time


def main():
    ap = argparse.ArgumentParser(prog="creditsetu")
    ap.add_argument("command", choices=["reproduce", "train", "experiments", "plots", "report",
                                        "validate", "validate-generator", "init-db", "serve"])
    ap.add_argument("--no-fail", action="store_true", help="validate: exit 0 even if a claim fails")
    ap.add_argument("--quick", action="store_true")
    ap.add_argument("--port", type=int, default=8000)
    a = ap.parse_args()
    t0 = time.time()

    if a.command in ("train", "reproduce"):
        from src import train
        train.main()
    if a.command in ("experiments", "reproduce"):
        from src import experiments
        experiments.run(quick=a.quick)
    if a.command in ("plots", "reproduce"):
        from src import generate_research_plots
        generate_research_plots.main()
    if a.command in ("report", "reproduce"):
        from src import report
        report.main()
    if a.command in ("validate", "reproduce"):
        from src import claims
        claims.main(["--no-fail"] if (a.no_fail or a.command == "reproduce") else [])
    if a.command == "validate-generator":
        from src.synthetic_generator import validate_generator
        validate_generator()
    if a.command == "init-db":
        from src.db.session import init_db
        init_db()
        print("Tables created.")
    if a.command == "serve":
        import uvicorn
        uvicorn.run("src.api.main:app", host="0.0.0.0", port=a.port)
    if a.command != "serve":
        print(f"Done in {time.time() - t0:.0f} s")


if __name__ == "__main__":
    main()
