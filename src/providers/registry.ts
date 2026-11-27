import fs from 'node:fs';
import path from 'node:path';
import { getKey, requireKey, type ProviderName } from '../core/env.js';
import type { Project } from '../core/project.js';
import type { StyleGuide } from '../core/schema.js';
import type { Capability, Provider } from './provider.js';
import { PixelLabClient } from './pixellab.js';
import { LudoClient } from './ludo.js';
import { OpenAIClient } from './openai.js';
import { ReplicateClient } from './replicate.js';
import { FalClient } from './fal.js';

/**
 * Provider preference by the style guide's `render`, first match wins.
 * Replicate comes last everywhere: it only does layers (which nothing else
 * does) and matting (a fallback for background removal).
 */
export const ROUTES: Record<StyleGuide['render'], ProviderName[]> = {
  pixel: ['pixellab', 'ludo', 'openai', 'replicate', 'fal'],
  painted: ['ludo', 'openai', 'pixellab', 'replicate', 'fal'],
  'prerendered-3d': ['ludo', 'openai', 'pixellab', 'replicate', 'fal'],
};

/**
 * Image → 3D (Phase 7): fal first, because it renders faithfully and costs
 * cents; Ludo's create3DModel is the fallback. Not routed by render.
 */
export const MODEL_ROUTE: ProviderName[] = ['fal', 'ludo'];
/** Rigging (Phase 9): Ludo first (1 credit, and any body), then Meshy through fal (humanoids) */
export const RIG_ROUTE: ProviderName[] = ['ludo', 'fal'];

export const IMAGE_PROVIDERS = ['pixellab', 'ludo', 'openai', 'replicate', 'fal'] as const;
export type ImageProviderName = (typeof IMAGE_PROVIDERS)[number];

const LUDO_ART_STYLE: Record<StyleGuide['render'], string> = {
  pixel: '16-Bit',
  painted: 'Hand-Painted',
  'prerendered-3d': 'Stylized 3D',
};

const LUDO_PERSPECTIVE: Record<StyleGuide['projection'], string> = {
  'three-quarter': 'High Angle',
  'top-down': 'Top-Down',
  side: 'Side-Scroll',
  abstract: 'Any perspective',
};

/**
 * Creates provider clients on demand (keys from .env) and picks one per call:
 * an explicit `provider` argument wins, otherwise the first provider in the
 * render route that has a key and the capability. Tests inject clients with
 * fake fetches through `overrides`.
 */
export class Providers {
  private readonly cache = new Map<ProviderName, Provider>();

  constructor(private readonly overrides: Partial<Record<ProviderName, Provider>> = {}) {}

  static of(overrides: Partial<Record<ProviderName, Provider>>): Providers {
    return new Providers(overrides);
  }

  /** A key is configured (or a client was injected) */
  has(name: ProviderName): boolean {
    return !!this.overrides[name] || !!getKey(name);
  }

  get(name: ProviderName): Provider {
    const injected = this.overrides[name];
    if (injected) return injected;
    let client = this.cache.get(name);
    if (!client) {
      switch (name) {
        case 'pixellab':
          client = new PixelLabClient({ apiKey: requireKey('pixellab') });
          break;
        case 'ludo':
          client = new LudoClient({ apiKey: requireKey('ludo') });
          break;
        case 'openai':
          client = new OpenAIClient({ apiKey: requireKey('openai') });
          break;
        case 'replicate':
          client = new ReplicateClient({ apiKey: requireKey('replicate') });
          break;
        case 'fal':
          client = new FalClient({ apiKey: requireKey('fal') });
          break;
      }
      this.cache.set(name, client);
    }
    return client;
  }

  pixellab(project?: Project): PixelLabClient {
    const p = this.get('pixellab');
    if (!(p instanceof PixelLabClient)) throw new Error('pixellab override must be a PixelLabClient');
    if (project) this.configure(project, p);
    return p;
  }

  /** Copy the style guide's provider settings onto a client before a call. */
  configure(project: Project, provider: Provider): Provider {
    const style = project.styleGuide();
    const readStyleFile = (file?: string) => {
      if (!file) return undefined;
      const p = path.resolve(project.styleDir, file);
      if (!fs.existsSync(p)) throw new Error(`Style file not found: ${project.rel(p)}`);
      return fs.readFileSync(p);
    };
    if (provider instanceof PixelLabClient) {
      const s = style.providerStyle.pixellab;
      provider.imageStyle = {
        outline: s.outline,
        shading: s.shading,
        detail: s.detail,
        view: s.view,
        model: s.imageModel,
        colorImage: readStyleFile(s.colorImage)?.toString('base64'),
      };
    } else if (provider instanceof LudoClient) {
      const s = style.providerStyle.ludo;
      provider.style = {
        artStyle: s.artStyle ?? LUDO_ART_STYLE[style.render],
        perspective: s.perspective ?? LUDO_PERSPECTIVE[style.projection],
        animateModel: s.animateModel,
        animateDuration: s.animateDuration,
        styleImage: readStyleFile(s.styleImage),
      };
    } else if (provider instanceof OpenAIClient) {
      provider.style = { ...style.providerStyle.openai };
    } else if (provider instanceof ReplicateClient) {
      provider.style = { ...style.providerStyle.replicate };
    } else if (provider instanceof FalClient) {
      provider.style = { ...style.providerStyle.fal };
    }
    return provider;
  }

  /**
   * Pick a provider for a capability. `accept` can veto a candidate (e.g.
   * PixelLab animation needs the asset to have a PixelLab character).
   */
  choose(
    project: Project,
    capability: Capability,
    explicit?: ProviderName,
    accept: (p: ProviderName) => boolean = () => true
  ): Provider {
    if (explicit) {
      const p = this.get(explicit);
      if (!p.capabilities.includes(capability)) {
        throw new Error(`${explicit} can't do "${capability}". Providers that can: ${this.capable(capability).join(', ') || 'none'}.`);
      }
      return this.configure(project, p);
    }
    const route = capability === 'model' ? MODEL_ROUTE : capability === 'rig' ? RIG_ROUTE : ROUTES[project.styleGuide().render];
    for (const name of route) {
      if (!this.has(name) || !accept(name)) continue;
      const p = this.get(name);
      if (p.capabilities.includes(capability)) return this.configure(project, p);
    }
    const capable = this.capable(capability);
    throw new Error(
      `No configured provider can do "${capability}" for render "${project.styleGuide().render}". ` +
        (capable.length ? `Providers with that capability: ${capable.join(', ')} — add a key to .env or pass provider.` : '')
    );
  }

  private capable(capability: Capability): ProviderName[] {
    return IMAGE_PROVIDERS.filter(n => (this.overrides[n]?.capabilities ?? STATIC_CAPABILITIES[n]).includes(capability));
  }
}

const STATIC_CAPABILITIES: Record<ImageProviderName, readonly Capability[]> = {
  pixellab: ['image', 'edit', 'remove-background', 'rotate', 'character', 'animate-character', 'animate-keyframes', 'tileset', 'skeleton', 'pixelart', 'balance'],
  ludo: ['image', 'edit', 'remove-background', 'rotate', 'animate-image', 'animate-keyframes', 'transfer-motion', 'proxy', 'model', 'rig', 'animate-model', 'balance'],
  openai: ['image', 'edit'],
  replicate: ['edit', 'remove-background', 'layers', 'depth'],
  fal: ['model', 'rig'],
};
