"""Structural regression test for the mandatory raw-path safety boundary.

This intentionally does not share fixtures with functional path tests: it
fails when a refactor removes the post-repair gate from the planner body.
"""

import ast
import inspect

import fast_create_path


def _has_raw_gate(tree):
    for node in ast.walk(tree):
        if not isinstance(node, ast.If):
            continue
        test = ast.unparse(node.test)
        if "not raw_report['ok']" not in test and 'not raw_report["ok"]' not in test:
            continue
        for child in ast.walk(node):
            if not isinstance(child, ast.Raise) or child.exc is None:
                continue
            if "NoSafeRawPathError" in ast.unparse(child.exc):
                return True
    return False


def run():
    source = inspect.getsource(fast_create_path._get_path_in_milliseconds_once)
    tree = ast.parse(source)
    assert _has_raw_gate(tree), "planner core must reject invalid raw paths before smoothing"
    print("[RAW PATH GATE PRESENCE TEST] post-repair raw safety gate is mandatory")


if __name__ == "__main__":
    run()
