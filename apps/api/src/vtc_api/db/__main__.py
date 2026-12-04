"""Alembic CLI without an ini file, so it works from the installed image too.

python -m vtc_api.db upgrade head      # DATABASE_URL from the environment
python -m vtc_api.db revision --autogenerate -m "add x"
"""

import sys

from alembic.config import CommandLine, Config


def main(argv: list[str] | None = None) -> None:
    cli = CommandLine(prog="python -m vtc_api.db")
    options = cli.parser.parse_args(argv)
    config = Config(cmd_opts=options)
    config.set_main_option("script_location", "vtc_api.db:migrations")
    cli.run_cmd(config, options)


if __name__ == "__main__":
    main(sys.argv[1:])
