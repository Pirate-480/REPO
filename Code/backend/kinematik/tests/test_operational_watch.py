from uuid import uuid4

from operational_hub import OperationalHub
from operational_store import OperationalStore
from operational_watch import publish_external_changes


def test_external_store_revision_reaches_clients_of_another_backend_instance(tmp_path):
    path = tmp_path / "shared-operational.db"
    writer = OperationalStore(path)
    reader = OperationalStore(path)
    remote_hub = OperationalHub()
    queue = remote_hub.subscribe("default")
    known = reader.revisions()

    writer.mutate({
        "workspace_id": "default",
        "command_id": str(uuid4()),
        "client_id": "backend-a",
        "expected_revision": 0,
        "type": "configuration.replace",
        "payload": {"configuration": {"source": "backend-a"}},
    })
    known = publish_external_changes(reader, remote_hub, known)

    event = queue.get_nowait()
    assert event["revision"] == 1
    assert event["state"]["source"] == "backend-a"
    assert known == {"default": 1}
    writer.close()
    reader.close()
