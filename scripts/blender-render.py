"""
Atelier's Blender render engine (Phase 14; atelier.json render.engine "blender").
A port of the Recycling Centre's render_glb.py, placed exactly as Atelier's own
renderer places a model, so either engine's frames land on the same pixels:

  blender -b --factory-startup -P scripts/blender-render.py -- job.json

job.json:
  glb        the model
  out        the folder PNGs are written to (<name>.png; shadow-<name>.png)
  front      degrees the model turns to face s (model.front.yaw)
  ground     [x, y, z] glTF offset that sets it on the ground (Atelier's groundScene)
  gamma      texture colours raised to this power (model.colour.gamma), or null
  width, height, scale, origin {x, y}   the frame: px, px per model unit, where the world origin lands
  views      [{ name, yaw, pitch }]
  samples    Cycles samples
  light      [x, y, z] towards the light in camera space (x right, y up, z towards the viewer), or null
  shadow     true: also the shadow on the ground alone, the model unseen
  shadow_views  the views to render shadows in (default: views); a flipped direction's
             shadow still falls away from the light, so it's rendered, not flipped

glTF is +Y up with the front towards +Z; Blender's importer makes that +Z up with
the front towards -Y. A turn about glTF Y is the same turn about Blender Z.
"""
import json
import math
import os
import sys

import bpy
from mathutils import Vector


def main():
    job = json.load(open(sys.argv[sys.argv.index('--') + 1]))
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=os.path.abspath(job['glb']))
    scene = bpy.context.scene
    meshes = [o for o in scene.objects if o.type == 'MESH']

    # on the ground as Atelier sets it: glTF (x, y, z) is Blender (x, -z, y)
    gx, gy, gz = job['ground']
    turntable = bpy.data.objects.new('turntable', None)
    scene.collection.objects.link(turntable)
    holder = bpy.data.objects.new('ground', None)
    scene.collection.objects.link(holder)
    holder.parent = turntable
    holder.location = (gx, -gz, gy)
    for o in list(scene.objects):
        if o not in (turntable, holder) and o.parent is None:
            o.parent = holder

    # materials: the texture as it is, with a little light for form (render_glb.py's)
    for o in meshes:
        for slot in o.material_slots:
            if not slot.material or not slot.material.use_nodes:
                continue
            nodes = slot.material.node_tree.nodes
            links = slot.material.node_tree.links
            principled = next((n for n in nodes if n.type == 'BSDF_PRINCIPLED'), None)
            output = next((n for n in nodes if n.type == 'OUTPUT_MATERIAL'), None)
            if principled is None or output is None:
                continue
            colour = principled.inputs['Base Color']
            source = colour.links[0].from_socket if colour.links else None
            if source is not None and job.get('gamma'):
                gamma = nodes.new('ShaderNodeGamma')
                gamma.inputs['Gamma'].default_value = job['gamma']
                links.new(source, gamma.inputs['Color'])
                source = gamma.outputs[0]
            diffuse = nodes.new('ShaderNodeBsdfDiffuse')
            emission = nodes.new('ShaderNodeEmission')
            mix = nodes.new('ShaderNodeMixShader')
            mix.inputs[0].default_value = 0.45
            if source is not None:
                links.new(source, diffuse.inputs['Color'])
                links.new(source, emission.inputs['Color'])
            else:
                diffuse.inputs['Color'].default_value = colour.default_value
                emission.inputs['Color'].default_value = colour.default_value
            links.new(emission.outputs[0], mix.inputs[1])
            links.new(diffuse.outputs[0], mix.inputs[2])
            links.new(mix.outputs[0], output.inputs['Surface'])

    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = int(job.get('samples', 16))
    scene.render.film_transparent = True
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGBA'
    scene.view_settings.view_transform = 'Standard'
    world = bpy.data.worlds.new('world')
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs[0].default_value = (1, 1, 1, 1)
    world.node_tree.nodes['Background'].inputs[1].default_value = 0.55
    scene.world = world

    width, height, scale = job['width'], job['height'], job['scale']
    camera = bpy.data.cameras.new('camera')
    camera.type = 'ORTHO'
    big = max(width, height)
    camera.ortho_scale = big / scale
    # the world origin on its pixel: the frustum moved off the axis through it
    camera.shift_x = (width / 2 - job['origin']['x']) / big
    camera.shift_y = (job['origin']['y'] - height / 2) / big
    camera.clip_start = 0.01
    camera.clip_end = 10000
    camera_object = bpy.data.objects.new('camera', camera)
    scene.collection.objects.link(camera_object)
    scene.camera = camera_object

    # the sun rides with the camera, so the light comes from the same side of
    # the screen in every view, as Atelier's own renderer lights it
    sun = bpy.data.lights.new('sun', 'SUN')
    sun.energy = 1.1
    sun.angle = math.radians(30)
    sun_object = bpy.data.objects.new('sun', sun)
    scene.collection.objects.link(sun_object)
    sun_object.parent = camera_object
    # camera space is Blender's own: x right, y up, z towards the viewer
    towards = Vector(job.get('light') or (-0.5, 0.6, 0.62))
    sun_object.rotation_euler = towards.to_track_quat('Z', 'Y').to_euler()
    scene.render.resolution_x = width
    scene.render.resolution_y = height
    scene.render.pixel_aspect_x = 1
    scene.render.pixel_aspect_y = 1
    os.makedirs(job['out'], exist_ok=True)

    def render(prefix, views):
        for view in views:
            pitch = math.radians(view['pitch'])
            distance = 50 / max(scale, 1e-9) * big
            camera_object.location = (0, -distance * math.cos(pitch), distance * math.sin(pitch))
            camera_object.rotation_euler = (math.pi / 2 - pitch, 0, 0)
            turntable.rotation_euler = (0, 0, math.radians(job.get('front', 0) + view['yaw']))
            scene.render.filepath = os.path.join(os.path.abspath(job['out']), f"{prefix}{view['name']}.png")
            bpy.ops.render.render(write_still=True)

    render('', job['views'])
    if job.get('shadow'):
        # the model unseen, over a ground that shows only what falls on it
        bpy.ops.mesh.primitive_plane_add(size=big / scale * 8)
        bpy.context.object.is_shadow_catcher = True
        for o in meshes:
            o.visible_camera = False
        # only the sun casts it: the sky's light, blocked near the model, would grey the whole ground
        world.node_tree.nodes['Background'].inputs[1].default_value = 0
        scene.cycles.samples = max(4, int(job.get('samples', 16)) // 2)
        render('shadow-', job.get('shadow_views') or job['views'])


main()
