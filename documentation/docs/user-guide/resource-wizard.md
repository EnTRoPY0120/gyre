# Resource Creation Wizard

The Gyre Resource Creation Wizard provides a guided, user-friendly interface for creating any of the 13 supported GitOps Toolkit resource types. It bridges the gap between manual YAML editing and high-level resource management.

## Accessing the Wizard

You can open the Resource Creation Wizard in three ways:

1. **Sidebar**: Click **Create Resource** in the sidebar.
2. **Command Palette**: Press `Ctrl+K` (or `Cmd+K` on macOS) and select **Create Resource**.
3. **Resource list**: On any resource type's list page, click **Create &lt;Kind&gt;** (for example **Create GitRepository**) to open the wizard for that type directly.

The first two open the template list at `/create`. These entries appear only for admins and editors. Creating resources in the cluster also requires `rbac.clusterRole.readOnly: false` in the Helm chart.

## Guided Workflow

When you select a resource type, the wizard initializes with a default template.

### Form Mode (Default)

Form mode provides a structured, validated way to configure your resource:

- **Sections**: Fields are grouped into logical sections (Basic, Source, Authentication, etc.).
- **Smart Validation**: Fields validate in real-time (e.g., K8s name patterns, sync intervals).
- **Conditional Visibility**: Fields only appear when relevant (e.g., the branch, tag, semver, or commit field follows the selected reference type).
- **Tooltips**: Hover over the "?" icon next to any field for detailed explanations and links to official documentation.

### YAML Mode

For power users, Gyre integrates a full **Monaco Editor** (the same editor powering VS Code):

- **Live Sync**: Changes in the form reflect immediately in the YAML, and vice versa. If one side has something the other cannot take, such as invalid YAML, Gyre says so and does not switch.
- **Syntax Highlighting**: Full YAML syntax highlighting and error detection.
- **Same Rules as kubectl**: `yes`, `on`, `y`, `n` and `True` are booleans, also as keys, `0644` is an octal number (420) and an empty value is `null`. Put quotes around text that looks like one of these, such as `"yes"`. In maps of text, such as labels, the form keeps these values as you typed them.
- **Merge Keys**: `<<: *name` takes over the keys of another map. As in kubectl, these also replace the same keys above the `<<`, so write it first and your own values below it.
- **Not Supported**: Integers from 2^53 (about 9 × 10^15) to 2^63 are refused, because Gyre would round them. Put them in quotes if the field takes text, or use kubectl.
- **Existing Resources**: The editor for them follows the same YAML rules.
- **Comments Preservation**: Gyre preserves your custom YAML comments when switching between modes. When you change something in the form, comments in that part can be lost. Aliases (`*name`) and merge keys are then replaced by their values in the whole document, without the comments beside them.
- **Copy Manifest**: Easily copy the generated YAML to your clipboard for use elsewhere.

## Advanced Features

### Dynamic Field Visibility

The wizard uses `showIf` logic to reduce clutter. For example, in a **GitRepository** template:

- Selecting "Branch" as the reference type shows the "Branch" field and hides "Tag" or "Commit".
- Selecting `azure` as the provider shows the "Service Account" field.

Authentication fields such as **Secret Name** are always visible; they do not depend on the URL scheme.

### Array and Object Management

Gyre handles complex Kubernetes structures:

- **Dynamic Lists**: Add or remove items from arrays (e.g., `dependsOn` or `patches`). Use **Add Item** for lists of strings and **Add Entry** for lists of objects.
- **Nested Objects**: Configure complex nested specifications through sub-forms.

### Progress Is Not Saved

The wizard does not save drafts. Navigating away or refreshing the page discards the form and YAML; copy the YAML first if you need to keep it. If you select another cluster after you filled something in, the form stays and asks which of the two it is for.

## Common Configurations

### GitRepository with SSH Authentication

To use a private Git repository with SSH:

1. Select the **GitRepository** template.
2. In **Source Configuration**, enter your SSH URL (e.g., `ssh://git@github.com/org/repo`).
3. In the **Authentication** section, provide the name of the Kubernetes Secret containing your SSH private key in the **Secret Name** field.
4. Gyre will automatically generate the `spec.secretRef` in the YAML.

### Kustomization with Dependencies

To deploy a resource that depends on another:

1. Select the **Kustomization** template.
2. In **Deployment Settings**, find the **Dependencies** (dependsOn) field.
3. Click **Add Entry** to add a new dependency.
4. Enter the `name` and `namespace` of the Kustomization that must be ready first.

## Resource Field Reference

Gyre supports all 13 resource types listed below. Click on a resource type for details about the fields exposed by its wizard template, or refer to the official Flux documentation for the complete API.

| Resource Type             | FluxCD Component            | Internal Reference                              | Official Docs                                                               |
| ------------------------- | --------------------------- | ----------------------------------------------- | --------------------------------------------------------------------------- |
| **GitRepository**         | Source Controller           | [Local Docs](./resources/GitRepository)         | [Official](https://fluxcd.io/flux/components/source/gitrepositories/)       |
| **HelmRepository**        | Source Controller           | [Local Docs](./resources/HelmRepository)        | [Official](https://fluxcd.io/flux/components/source/helmrepositories/)      |
| **HelmChart**             | Source Controller           | [Local Docs](./resources/HelmChart)             | [Official](https://fluxcd.io/flux/components/source/helmcharts/)            |
| **Bucket**                | Source Controller           | [Local Docs](./resources/Bucket)                | [Official](https://fluxcd.io/flux/components/source/buckets/)               |
| **OCIRepository**         | Source Controller           | [Local Docs](./resources/OCIRepository)         | [Official](https://fluxcd.io/flux/components/source/ocirepositories/)       |
| **Kustomization**         | Kustomize Controller        | [Local Docs](./resources/Kustomization)         | [Official](https://fluxcd.io/flux/components/kustomize/kustomizations/)     |
| **HelmRelease**           | Helm Controller             | [Local Docs](./resources/HelmRelease)           | [Official](https://fluxcd.io/flux/components/helm/helmreleases/)            |
| **Alert**                 | Notification Controller     | [Local Docs](./resources/Alert)                 | [Official](https://fluxcd.io/flux/components/notification/alerts/)          |
| **Provider**              | Notification Controller     | [Local Docs](./resources/Provider)              | [Official](https://fluxcd.io/flux/components/notification/providers/)       |
| **Receiver**              | Notification Controller     | [Local Docs](./resources/Receiver)              | [Official](https://fluxcd.io/flux/components/notification/receivers/)       |
| **ImageRepository**       | Image Reflector Controller  | [Local Docs](./resources/ImageRepository)       | [Official](https://fluxcd.io/flux/components/image/imagerepositories/)      |
| **ImagePolicy**           | Image Reflector Controller  | [Local Docs](./resources/ImagePolicy)           | [Official](https://fluxcd.io/flux/components/image/imagepolicies/)          |
| **ImageUpdateAutomation** | Image Automation Controller | [Local Docs](./resources/ImageUpdateAutomation) | [Official](https://fluxcd.io/flux/components/image/imageupdateautomations/) |
