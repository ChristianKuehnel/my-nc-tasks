# Apple review Nextcloud server

This deployment creates a separate Nextcloud instance with synthetic tasks for
Apple review. It does not use a private Nextcloud server or private network.

## Prerequisites

- An OCI account with available Always Free Ampere A1 and block storage capacity
  in its home region. Add API credentials to `~/.oci/config`; the operator needs
  tenancy-wide read access for the quota check and permission to manage compute,
  networking, and volumes in the chosen compartment. Use a dedicated
  compartment if one is available. The playbook never selects a paid fallback.
- A local SSH key and the IPv4 address from which you connect to OCI, as a
  single `/32`. Only that address can use SSH. Public TCP ports 80 and 443
  serve Nextcloud and its certificate challenge.
- An available OCI availability domain in the home region. Select it from the
  OCI Console. If OCI reports `Out of host capacity`, change the domain and
  retry; the dedicated network can be reused.
- The public name is `<reserved-ip-with-hyphens>.sslip.io`. This public DNS
  service maps the name to the IPv4 address without a separately managed
  DNS record. Caddy obtains a publicly trusted certificate. This requires
  public DNS and the certificate authority to be reachable.

## Deploy and verify

From `infra/apple-review/`:

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
ansible-galaxy collection install -r requirements.yml -p .ansible/collections
export ANSIBLE_COLLECTIONS_PATH="$PWD/.ansible/collections"
export ANSIBLE_CONFIG="$PWD/ansible.cfg"

mkdir -m 700 local
install -m 600 review.example.yml local/review.yml
# Replace the example values and set two distinct, random passwords.
ansible-playbook -i localhost, site.yml
ansible-playbook -i localhost, verify.yml
```

`site.yml` provisions the tagged OCI network, A1 VM (1 OCPU, 2 or 4 GB RAM),
a 50 GB boot volume, and a reserved IPv4 address. It sets up Caddy, Nextcloud
with SQLite, and the Nextcloud Tasks app. It checks public TLS, the Login Flow
v2 start endpoint and the review user's authenticated CalDAV access. On the
first successful deployment it seeds two writable calendars with five tasks.
Subsequent runs leave the review edits and deletions alone.

`local/apple-review.md` contains the review URL, username, and instructions.
Copy the password from `local/review.yml` directly into App Store Connect.
Both local files are ignored by Git and restricted to the operator.

Before handing the server to Apple, install the intended TestFlight build on
an iPhone and use mobile data to sign in. Open both sample lists and edit a
task. Confirm the new value independently using the Nextcloud Tasks web UI.
Rerun `site.yml` and confirm it preserves the edit. Do not send the
administrator account or real task data to reviewers.

## Configure a VM that is already reserved for review

If Always Free capacity prevents launching a new VM, the same application
setup can use an existing **dedicated Ubuntu OCI VM**. Start from a clean
installation. Give it public IPv4, allow TCP 80/443 from the internet, and
restrict SSH to the operator. Set `review_existing_instance_id` to its
instance OCID in `local/review.yml`, then run:

```sh
ansible-playbook -i localhost, configure-existing.yml
```

This playbook checks the selected OCI instance and runs the same installation,
verification and handoff as `site.yml`. It does not create, reimage, stop or
delete OCI resources. The lifecycle playbooks below only manage resources
created by `site.yml`; manage a pre-existing instance separately in OCI.

## Stop and remove

```sh
ansible-playbook -i localhost, stop.yml
# Start the existing VM again and recheck public access:
ansible-playbook -i localhost, site.yml
# After review, deliberately remove this named deployment and its data:
ansible-playbook -i localhost, destroy.yml -e destroy_confirmation=my-nc-tasks-apple-review
```

Stopping keeps the data and the public address; it takes the demo offline.
Leave the VM running throughout review and recheck it with `verify.yml`.
OCI may reclaim an idle Always Free instance; don't submit a dead URL to
Apple. The teardown uses the deployment name and ownership tags and removes
the instance with its boot volume, the reserved address, and its own network.
It does not delete the ignored local handoff and settings. There is no
provider-managed DNS record to delete for `sslip.io`.
