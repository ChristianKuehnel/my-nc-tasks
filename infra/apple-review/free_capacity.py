"""Conservatively check the OCI home-region A1 and storage allowances."""

import sys

import oci


def list_all(method, *args, **kwargs):
    return oci.pagination.list_call_get_all_results(method, *args, **kwargs).data


def live(resources):
    return [resource for resource in resources if resource.lifecycle_state != "TERMINATED"]


def check_capacity(config, target_compartment, name, memory_gb):
    tenancy = config["tenancy"]
    identity = oci.identity.IdentityClient(config)
    if not any(
        region.is_home_region and region.region_name == config["region"]
        for region in identity.list_region_subscriptions(tenancy).data
    ):
        raise ValueError("The OCI profile must use the tenancy's home region.")

    compartments = [tenancy] + [
        item.id for item in list_all(
            identity.list_compartments, tenancy, compartment_id_in_subtree=True,
            access_level="ANY", lifecycle_state="ACTIVE",
        )
    ]
    if target_compartment not in compartments:
        raise ValueError("The review compartment is not active in this tenancy.")

    compute = oci.core.ComputeClient(config)
    block = oci.core.BlockstorageClient(config)
    domains = identity.list_availability_domains(tenancy).data
    ocpus = 1
    memory = memory_gb
    storage = 0
    existing = False
    for compartment in compartments:
        for instance in live(list_all(compute.list_instances, compartment)):
            if (
                compartment == target_compartment
                and instance.display_name == name
                and instance.freeform_tags == {"my-nc-tasks-apple-review": name}
            ):
                if existing or instance.shape != "VM.Standard.A1.Flex":
                    raise ValueError("Unexpected existing resources at the review instance name.")
                if instance.lifecycle_state not in ("RUNNING", "STOPPED"):
                    raise ValueError("The review instance is busy; rerun when it has settled.")
                existing = True
            elif instance.shape == "VM.Standard.A1.Flex":
                ocpus += instance.shape_config.ocpus
                memory += instance.shape_config.memory_in_gbs
        storage += sum(
            item.size_in_gbs for item in live(list_all(
                block.list_volumes, compartment_id=compartment,
            ))
        )
        for domain in domains:
            storage += sum(
                item.size_in_gbs for item in live(list_all(
                    block.list_boot_volumes,
                    availability_domain=domain.name, compartment_id=compartment,
                ))
            )
    if ocpus > 2 or memory > 12 or storage + (0 if existing else 50) > 200:
        raise ValueError("Insufficient Always Free A1 or volume capacity. No resources created.")


if __name__ == "__main__":
    config_path, profile, compartment, deployment_name, memory = sys.argv[1:]
    try:
        check_capacity(
            oci.config.from_file(config_path, profile), compartment, deployment_name, int(memory)
        )
    except oci.exceptions.ServiceError as error:
        sys.exit(f"OCI preflight failed: {error.operation_name} ({error.status}, {error.code}).")
    except ValueError as error:
        sys.exit(str(error))
    print("The deployment fits the home-region A1 and storage allowances.")
