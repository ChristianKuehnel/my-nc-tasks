import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from free_capacity import check_capacity


class CapacityTest(unittest.TestCase):
    def setUp(self):
        self.config = {"tenancy": "tenancy", "region": "home"}
        self.identity = Mock()
        self.compute = Mock()
        self.block = Mock()
        self.identity.list_region_subscriptions.return_value.data = [
            SimpleNamespace(is_home_region=True, region_name="home")
        ]
        self.identity.list_compartments.return_value.data = []
        self.identity.list_availability_domains.return_value.data = [
            SimpleNamespace(name="ad")
        ]
        self.compute.list_instances.return_value.data = []
        self.block.list_volumes.return_value.data = []
        self.block.list_boot_volumes.return_value.data = []
        for name, client in (
            ("identity.IdentityClient", self.identity),
            ("core.ComputeClient", self.compute),
            ("core.BlockstorageClient", self.block),
        ):
            self.enterContext(patch(f"free_capacity.oci.{name}", return_value=client))
        self.enterContext(patch(
            "free_capacity.list_all",
            side_effect=lambda method, *args, **kwargs: method(*args, **kwargs).data,
        ))

    def instance(self, name, cpus, ram, tags, state="RUNNING"):
        return SimpleNamespace(
            shape="VM.Standard.A1.Flex",
            lifecycle_state=state,
            shape_config=SimpleNamespace(ocpus=cpus, memory_in_gbs=ram),
            display_name=name,
            freeform_tags=tags,
        )

    def test_existing_unrelated_usage_counts_toward_allowance(self):
        self.compute.list_instances.return_value.data = [self.instance("other", 2, 8, {})]
        with self.assertRaisesRegex(ValueError, "Insufficient Always Free"):
            check_capacity(self.config, "tenancy", "review", 2)

    def test_existing_tagged_instance_and_disk_are_not_counted_twice(self):
        self.compute.list_instances.return_value.data = [
            self.instance("review", 1, 2, {"my-nc-tasks-apple-review": "review"}, "STOPPED"),
            self.instance("other", 1, 8, {}),
        ]
        self.block.list_boot_volumes.return_value.data = [
            SimpleNamespace(size_in_gbs=200, lifecycle_state="AVAILABLE")
        ]
        check_capacity(self.config, "tenancy", "review", 4)

    def test_storage_and_home_region_are_checked_before_creation(self):
        self.block.list_volumes.return_value.data = [
            SimpleNamespace(size_in_gbs=151, lifecycle_state="AVAILABLE")
        ]
        with self.assertRaisesRegex(ValueError, "Insufficient Always Free"):
            check_capacity(self.config, "tenancy", "review", 2)
        with self.assertRaisesRegex(ValueError, "home region"):
            check_capacity({**self.config, "region": "other"}, "tenancy", "review", 2)
