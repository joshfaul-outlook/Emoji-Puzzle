# Shared project administration identity

The shared admin gate uses the existing Microsoft Entra workforce directory. One
API application holds per-project human and application roles; each site has
its own browser application. The APIs validate Microsoft access tokens themselves
and enforce their project-specific roles. Player accounts are unrelated.

## Directory preparation

An Entra directory administrator must first determine the directory tenant ID and
the object ID of the intended initial administrator. The object must be an
enabled user **in this directory**; invite a personal Microsoft account or an
external work/school account as a B2B guest and have the invitation redeemed
before assigning its directory object ID. Verify the identity in Entra directly;
do not infer it from a Git commit email or the first person who signs in.

Review `tools/identity/manifest.json`: its roles, fixed permission IDs, browser
redirect URLs, and exact GitHub repository/environment federation subject are
the configuration source of truth. The two future projects' callback URLs are
initial registrations to be reviewed before their respective phases. Their
existing applications remain unchanged until migrated.

With Azure CLI authenticated to the intended tenant under an account with
application and app-role assignment permissions, run the dry run:

```sh
node tools/identity/provision.mjs --tenant-id=<tenant-guid> --admin-object-id=<verified-user-object-guid>
```

It prints the intended configuration without contacting or changing Entra.
After reviewing it, repeat with `--apply`. The script verifies the active tenant
and enabled administrator, creates marked registrations, configures the three user
roles, six application roles, v2 access tokens, `idtyp`, scope and approved
redirects, and assigns the three human roles directly to that administrator. It
preauthorizes the registered browsers for `Admin.Access` and assigns only
`Emojizzle.Smoke` to the Emojizzle smoke service principal. The GitHub trust is
limited to `repo:joshfaul-outlook/Emoji-Puzzle:environment:production`.
The product administrator receives those app roles only; the script does not
grant app ownership or directory-administration rights. A directory administrator
must separately ensure the created applications have an appropriate owner for
long-term management and recovery.

The script is retryable; it adds the desired entries without removing unrelated
role assignments. A name collision with an unmarked application, duplicate
application name, unexpected browser redirect, mismatched permission ID/value,
or conflicting federation credential stops execution for manual review. Entra
changes can take time to propagate. If an apply fails partway through, inspect
the error and allow directory changes to propagate before retrying. Check the
directory for already-created registrations first; do not create duplicates.
The script does not create secrets or change Azure RBAC.

## Configure the Emojizzle release

The script prints public identifiers after a successful apply. Configure these as
**repository variables**, because static frontend validation/build occurs before
the protected production environment is entered:

| Repository variable | Value |
| --- | --- |
| `ADMIN_TENANT_ID` | Directory tenant GUID |
| `ADMIN_API_CLIENT_ID` | Shared API application's client ID |
| `EMOJIZZLE_ADMIN_CLIENT_ID` | Emojizzle browser application's client ID |
| `EMOJIZZLE_SMOKE_CLIENT_ID` | Emojizzle smoke application's client ID |
| `EMOJIZZLE_AUTOMATION_CLIENT_IDS` | Optional comma-separated approved automation application IDs |

The workflow maps these identifiers into both the sealed frontend build and
Static Web Apps API settings. They are identifiers, not passwords. Protect the
GitHub `production` environment with deployment branch restrictions and
required reviewers as appropriate; its environment identity is the GitHub OIDC
trust boundary. Retain existing Azure deployment credentials and player recovery
secrets. The smoke login uses its own federated client and must not share the
deployment principal. It checks anonymous denial, its own authenticated
identity, read access, a forbidden write, and the rendered admin catalog without printing its access token. The sealed release includes its browser driver; the GitHub runner must provide Chrome or Chromium.

Before enabling deployment, ensure the production identity variables agree with
the identifiers embedded in the exact validated release artifact. An old
artifact built with different public identifiers must not be deployed with new
API settings. Confirm human sign-in interactively after release; machine smoke
cannot prove the Microsoft popup or user role assignment works.

## Grant and revoke

Invite the person to this tenant if necessary, confirm their directory object,
then use Enterprise applications > Shared Project Administration API > Users
and groups to assign each intended `<Project>.Admin` app role directly to that
user. Do not use directory-wide administrator roles or grant unrelated projects.
Assign application permissions separately to specifically approved automation
identities; the browser role never grants machine access. Group-based assignment
may require a paid Entra licence.

Remove the app-role assignments to revoke access. Existing issued access tokens
remain usable until their actual expiry (usually 60–90 minutes) and directory
changes may take time to propagate. Disabling an app-role definition alone does
not remove existing assignments. Test removal with a newly issued token. A
directory/application administrator should retain a separately protected route
to repair role assignments if an owner account is lost.

## Local operation and rollback

For local frontend builds supply `NEXT_PUBLIC_ENTRA_TENANT_ID`,
`NEXT_PUBLIC_ENTRA_CLIENT_ID`, and `NEXT_PUBLIC_ENTRA_API_CLIENT_ID` using the
same approved public IDs. The local registered callback is
`http://localhost:3000/admin/auth/`. API configuration additionally requires
`ADMIN_TENANT_ID`, `ADMIN_API_CLIENT_ID`, `ADMIN_BROWSER_CLIENT_IDS`,
and, when used, `ADMIN_AUTOMATION_CLIENT_IDS` and `ADMIN_SMOKE_CLIENT_IDS`.
`SITE_ORIGIN` controls the primary API origin;
`ADMIN_ALLOWED_ORIGINS` lists explicit additional trusted origins.

For rollback, preserve the previous verified artifact and its matching runtime
settings. Reverting code alone after the identity cutover cannot recreate
removed password configuration. If a rollback is explicitly authorized,
restore the exact prior artifact and its previous protected configuration,
verify both gameplay and admin protection, and then reapply the new release
only after the failure is resolved. Do not print or commit legacy passwords.
