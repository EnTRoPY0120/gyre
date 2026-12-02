import {
	BookKey,
	BookLock,
	Boxes,
	Braces,
	Clock,
	Container,
	Database,
	FileCode,
	FileKey,
	FileLock,
	Ghost,
	HardDrive,
	HardDriveDownload,
	Image,
	KeyRound,
	Layers2,
	ListChecks,
	Network,
	RefreshCw,
	Shapes,
	Shield,
	ShipWheel,
	Shuffle,
	SquareDashed,
	Tag,
	UserCog
} from '@lucide/svelte';
import HpaIcon from './HpaIcon.svelte';

type LucideIcon = typeof Boxes;

/**
 * An icon for a kind: a name for the app's own `ui/Icon.svelte` (the Flux kinds,
 * so the graph matches the sidebar and command palette) or a lucide component.
 */
export type KindIconSource = string | LucideIcon | typeof HpaIcon;

const ICONS: Record<string, KindIconSource> = {
	// Flux: the app's own icons where they exist (the sidebar's Kustomize logo and
	// the command palette's per-kind icons); HelmRelease uses lucide's ship wheel.
	Kustomization: 'kustomize',
	HelmRelease: ShipWheel,
	GitRepository: 'gitrepository',
	OCIRepository: 'ocirepository',
	HelmRepository: 'helmrepository',
	HelmChart: 'helmchart',
	Bucket: 'bucket',
	Alert: 'alert',
	Provider: 'provider',
	Receiver: 'receiver',
	ImageRepository: Image,
	ImagePolicy: Tag,
	ImageUpdateAutomation: RefreshCw,
	// Workloads
	Deployment: Boxes,
	ReplicaSet: Layers2,
	StatefulSet: Database,
	DaemonSet: Ghost,
	Pod: Container,
	Job: ListChecks,
	CronJob: Clock,
	HorizontalPodAutoscaler: HpaIcon,
	// Networking
	Service: Network,
	// After the official Kubernetes Ingress icon: crossing arrows.
	Ingress: Shuffle,
	NetworkPolicy: Shield,
	// Config and storage
	ConfigMap: FileCode,
	Secret: KeyRound,
	PersistentVolume: HardDrive,
	PersistentVolumeClaim: HardDriveDownload,
	// Cluster
	Namespace: SquareDashed,
	ServiceAccount: UserCog,
	// RBAC: a file is namespaced and a book cluster-wide; a lock is a role, a key a binding.
	Role: FileLock,
	RoleBinding: FileKey,
	ClusterRole: BookLock,
	ClusterRoleBinding: BookKey,
	CustomResourceDefinition: Braces
};

/** Icon for a Kubernetes kind in the managed objects graph; a generic shape for others. */
export function kindIcon(kind: string): KindIconSource {
	return ICONS[kind] ?? Shapes;
}
