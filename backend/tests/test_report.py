import pytest
from backend.app.sessions.session import Session, DuplicateReportError


@pytest.fixture
def session():
    session = Session("abc123")
    for pid, name in [("p1", "Casey"), ("p2", "Taylor"), ("p3", "Jordan")]:
        session.add_player(pid, name)
    session.current_round = 1
    session.round_groups = {1: [["p1", "p2"], ["p3"]]}
    session.group_answers = {1: {0: {"p1": "Answer 1", "p2": "Answer 2"}}}
    return session


def test_unreported_by_default(session):
    assert session.report_count(1, "p1") == 0
    assert not session.is_reported(1, "p1")


def test_report_sets_flag_and_count(session):
    assert session.add_report(1, "p1", "p2") == 1
    assert session.is_reported(1, "p1")
    assert session.report_count(1, "p1") == 1


def test_two_reports_count_as_two(session):
    session.add_report(1, "p1", "p2")
    assert session.add_report(1, "p1", "p3") == 2


def test_duplicate_report_rejected(session):
    session.add_report(1, "p1", "p2")
    with pytest.raises(DuplicateReportError):
        session.add_report(1, "p1", "p2")
    assert session.report_count(1, "p1") == 1


def test_cannot_report_own_submission(session):
    with pytest.raises(ValueError):
        session.add_report(1, "p1", "p1")


def test_unknown_reporter_rejected(session):
    with pytest.raises(ValueError):
        session.add_report(1, "p1", "p4")


def test_report_on_missing_submission_rejected(session):
    with pytest.raises(ValueError):
        session.add_report(1, "p3", "p1")
    assert not session.is_reported(1, "p3")

def test_kicking_author_clears_reports(session):
    session.add_report(1, "p1", "p2")
    session.kick_player("p1")
    assert session.report_count(1, "p1") == 0