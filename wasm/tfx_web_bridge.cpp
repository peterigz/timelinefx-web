/*
	TimelineFX WebAssembly CPU bridge: flat extern "C" ABI over TimelineFXLib and tfx_impl_common.

	Table of contents, search for the keyword to jump to the section:
	[Bridge_helpers]		Slot tables, atlas layer allocation, and descriptor traversal
	[Lifecycle_and_ABI]		ABI layout verification, init/shutdown, memory, and logging
	[Libraries]				.tfx library loading, freeing, layer flags, and bounds queries
	[Stages]				Stage lifecycle, camera, simulation stepping, and diagnostics
	[Templates_and_Effects]	Generational effect templates and live effect controls
	[User_Spawn_Locations]	64-bit user spawn location management
	[Global_Forces]			Stage global force fields
	[Ribbon_Trails]			Trail styles, standalone white atlas, and point/blade trails
	[Frame_Gather]			Per-frame snapshot gathering for billboards, GPU particles, and ribbons
	[Baked_Sprite_Data]		.tfxsd baked animation loading, playback, and frame gather
*/

#include "tfx_web_bridge.h"
#include "tfx_impl_common.h"
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define TFX_WEB_EXPORT extern "C" EMSCRIPTEN_KEEPALIVE
#else
#define TFX_WEB_EXPORT extern "C"
#endif

#define TFX_WEB_MAX_LIBRARIES 64
#define TFX_WEB_MAX_STAGES 32
#define TFX_WEB_MAX_TEMPLATES 1024
#define TFX_WEB_MAX_BAKED_MANAGERS 32
#define TFX_WEB_LOG_CAPACITY (64 * 1024)

static_assert(sizeof(void *) == 4, "tfx_web_bridge assumes wasm32 32-bit pointers");
static_assert(sizeof(tfx_web_atlas_upload_t) == 20, "tfx_web_atlas_upload_t size mismatch");
static_assert(sizeof(tfx_web_color_ramp_layer_t) == 24, "tfx_web_color_ramp_layer_t size mismatch");
static_assert(sizeof(tfx_web_key_range_t) == 20, "tfx_web_key_range_t size mismatch");
static_assert(sizeof(tfx_ribbon_bucket_globals_t) == 112, "tfx_ribbon_bucket_globals_t changed, update globals_bytes");
static_assert(offsetof(tfx_ribbon_bucket_globals_t, lerp) == 88, "tfx_ribbon_bucket_globals_t::lerp offset changed");
static_assert(sizeof(tfx_web_ribbon_bucket_t) == 136, "tfx_web_ribbon_bucket_t size mismatch");
static_assert(sizeof(tfx_web_frame_snapshot_t) == 168, "tfx_web_frame_snapshot_t size mismatch");
static_assert(offsetof(tfx_web_frame_snapshot_t, gpu_dispatch_keys_ptr) == 156, "tfx_web_frame_snapshot_t::gpu_dispatch_keys_ptr offset changed");
static_assert(sizeof(tfx_web_baked_static_t) == 88, "tfx_web_baked_static_t size mismatch");
static_assert(sizeof(tfx_web_baked_snapshot_t) == 64, "tfx_web_baked_snapshot_t size mismatch");
static_assert(sizeof(tfx_web_diagnostics_t) == 48, "tfx_web_diagnostics_t size mismatch");
static_assert(sizeof(tfx_web_global_force_params_t) == 104, "tfx_web_global_force_params_t size mismatch");
static_assert(sizeof(tfx_web_trail_style_params_t) == 324, "tfx_web_trail_style_params_t size mismatch");
static_assert(sizeof(tfx_web_abi_layout_t) == 48, "tfx_web_abi_layout_t size mismatch");
static_assert(sizeof(tfx_instance_t) == 48, "tfx_instance_t size mismatch");
static_assert(sizeof(tfx_gpu_image_data_t) == 48, "tfx_gpu_image_data_t size mismatch");
static_assert(sizeof(tfx_gpu_particle_properties_t) == 32, "tfx_gpu_particle_properties_t size mismatch");
static_assert(sizeof(tfx_ribbon_vertex_t) == 32, "tfx_ribbon_vertex_t size mismatch");
static_assert(sizeof(tfx_gpu_particle_push_t) == 64, "tfx_gpu_particle_push_t size mismatch");
static_assert(sizeof(tfx_sprite_data_push_t) == 48, "tfx_sprite_data_push_t size mismatch");
static_assert(sizeof(tfx_ribbon_data_push_t) == 32, "tfx_ribbon_data_push_t size mismatch");
static_assert(tfxVIEW_LIGHT_OFFSET == 160 && tfxVIEW_UNIFORMS_SIZE == 224, "view uniforms layout changed");
static_assert(tfxSpawnLocationAdd_transient == (1u << 0) && tfxSpawnLocationAdd_no_auto_remove == (1u << 1) && tfxSpawnLocationAdd_expire_effect == (1u << 2),
	"tfxSpawnLocationAddFlags bit layout changed, update TFX_SPAWN_LOCATION_FLAGS in abi.ts");
static_assert(tfxLayerFlags_writes_depth == (1u << 0) && tfxLayerFlags_lit == (1u << 1) && tfxLayerFlags_blend_mask == (3u << 2),
	"tfxLayerFlags bit layout changed, update TFX_LAYER_FLAGS in abi.ts");
static_assert(tfxRibbonDispatchFlags_trail == (1u << 0), "tfxRibbonDispatchFlags changed, update abi.ts");
static_assert(tfxEffectFace_up == 0 && tfxEffectFace_backwards == 5, "tfx_effect_face changed, update abi.ts");
static_assert(tfxGlobalForce_wind == 0 && tfxGlobalForce_shockwave == 3, "tfx_global_force_type changed, update abi.ts");
static_assert(tfxTrailAngle_face_camera == 0 && tfxTrailAngle_blade == 2, "tfx_trail_angle_type changed, update abi.ts");
static_assert(tfxTrailUV_stretch == 0 && tfxTrailUV_tile_by_time == 1, "tfx_trail_uv_type changed, update abi.ts");

typedef struct tfx_web_library_slot_s {
	tfx_library library;
	tfx_impl_shapes_t shapes;
	tfx_impl_atlas_t atlas;
	bool active;
} tfx_web_library_slot_t;

typedef struct tfx_web_stage_slot_s {
	tfx_stage stage;
	tfx_impl_ribbon_staging_t ribbon_staging;
	bool active;
} tfx_web_stage_slot_t;

typedef struct tfx_web_template_slot_s {
	tfx_effect_template effect_template;
	uint32_t library_id;
	uint16_t generation;
	bool active;
} tfx_web_template_slot_t;

typedef struct tfx_web_baked_slot_s {
	tfx_animation_manager manager;
	tfx_gpu_shapes baked_shapes;
	tfx_impl_shapes_t shapes;
	tfx_impl_atlas_t atlas;
	void *emitters_staging;
	uint32_t emitters_bytes;
	bool active;
} tfx_web_baked_slot_t;

typedef struct tfx_web_context_s {
	bool initialised;
	tfx_web_library_slot_t libraries[TFX_WEB_MAX_LIBRARIES];
	tfx_web_stage_slot_t stages[TFX_WEB_MAX_STAGES];
	tfx_web_template_slot_t templates[TFX_WEB_MAX_TEMPLATES];
	tfx_web_baked_slot_t baked_managers[TFX_WEB_MAX_BAKED_MANAGERS];
	uint32_t trail_white_library_id;
	uint32_t trail_white_baked_id;
	tfx_impl_shapes_t trail_white_shapes;
	tfx_impl_atlas_t trail_white_atlas;
	bool trail_white_owned;
	bool atlas_layers_used[256];

	//Reusable scratch buffers for frame snapshots
	tfx_web_frame_snapshot_t frame_snapshot;
	tfx_web_baked_snapshot_t baked_snapshot;
	tfx_web_baked_static_t baked_static;
	tfx_web_color_ramp_layer_t color_ramp_layer;
	tfx_web_diagnostics_t diagnostics;
	tfx_web_abi_layout_t abi_layout;

	uint32_t layer_flags[tfxLAYERS];
	uint32_t layer_key_offsets[tfxLAYERS];
	uint32_t layer_key_counts[tfxLAYERS];
	tfx_web_key_range_t *key_ranges;
	uint32_t key_ranges_capacity;

	tfx_gpu_particle_push_t gpu_push_constants;
	void *gpu_upload_staging;
	size_t gpu_upload_staging_capacity;
	uint32_t *gpu_dispatch_slot_counts;
	uint32_t *gpu_dispatch_keys;
	uint32_t gpu_dispatch_slot_counts_capacity;

	tfx_web_ribbon_bucket_t *live_ribbon_buckets;
	uint32_t live_ribbon_buckets_capacity;
	tfx_web_ribbon_bucket_t *baked_ribbon_buckets;
	uint32_t baked_ribbon_buckets_capacity;
	tfx_sprite_data_push_t sprite_data_push;
	tfx_ribbon_data_push_t ribbon_data_push;

	char log_buffer[TFX_WEB_LOG_CAPACITY];
	uint32_t log_length;
} tfx_web_context_t;

//--- Bridge_helpers

tfxINTERNAL tfx_web_context_t tfx_web;

tfxINTERNAL uint32_t tfx_web__ptr_u32(const void *pointer) {
	return (uint32_t)(uintptr_t)pointer;
}

tfxINTERNAL void tfx_web__print_callback(const char *message, void *user_data) {
	(void)user_data;
	if (!message) {
		return;
	}
	size_t length = strlen(message);
	if (length == 0) {
		return;
	}
	if (tfx_web.log_length + length + 2 >= TFX_WEB_LOG_CAPACITY) {
		tfx_web.log_length = 0;
	}
	if (length + 2 < TFX_WEB_LOG_CAPACITY) {
		memcpy(tfx_web.log_buffer + tfx_web.log_length, message, length);
		tfx_web.log_length += (uint32_t)length;
		if (message[length - 1] != '\n') {
			tfx_web.log_buffer[tfx_web.log_length++] = '\n';
		}
		tfx_web.log_buffer[tfx_web.log_length] = '\0';
	}
}

tfxINTERNAL tfx_web_library_slot_t *tfx_web__get_library_slot(uint32_t library_id) {
	if (library_id == 0 || library_id > TFX_WEB_MAX_LIBRARIES) {
		return NULL;
	}
	tfx_web_library_slot_t *slot = &tfx_web.libraries[library_id - 1];
	return slot->active ? slot : NULL;
}

tfxINTERNAL tfx_web_stage_slot_t *tfx_web__get_stage_slot(uint32_t stage_id) {
	if (stage_id == 0 || stage_id > TFX_WEB_MAX_STAGES) {
		return NULL;
	}
	tfx_web_stage_slot_t *slot = &tfx_web.stages[stage_id - 1];
	return slot->active ? slot : NULL;
}

tfxINTERNAL uint32_t tfx_web__make_template_id(uint32_t slot_index, uint16_t generation) {
	return ((uint32_t)generation << 16) | (slot_index + 1u);
}

tfxINTERNAL uint16_t tfx_web__next_generation(uint16_t current) {
	uint16_t next = (uint16_t)(current + 1u);
	return next ? next : 1u;
}

tfxINTERNAL tfx_web_template_slot_t *tfx_web__get_template_slot(uint32_t template_id) {
	uint32_t slot_index = (template_id & 0xFFFFu);
	uint16_t generation = (uint16_t)(template_id >> 16);
	if (slot_index == 0 || slot_index > TFX_WEB_MAX_TEMPLATES || generation == 0) {
		return NULL;
	}
	tfx_web_template_slot_t *slot = &tfx_web.templates[slot_index - 1];
	return (slot->active && slot->generation == generation) ? slot : NULL;
}

tfxINTERNAL tfx_web_baked_slot_t *tfx_web__get_baked_slot(uint32_t baked_id) {
	if (baked_id == 0 || baked_id > TFX_WEB_MAX_BAKED_MANAGERS) {
		return NULL;
	}
	tfx_web_baked_slot_t *slot = &tfx_web.baked_managers[baked_id - 1];
	return slot->active ? slot : NULL;
}

tfxINTERNAL tfx_library tfx_web__first_active_library(void) {
	for (uint32_t index = 0; index != TFX_WEB_MAX_LIBRARIES; ++index) {
		if (tfx_web.libraries[index].active) {
			return tfx_web.libraries[index].library;
		}
	}
	return NULL;
}

tfxINTERNAL uint32_t tfx_web__allocate_atlas_layers(uint32_t layer_count) {
	if (layer_count == 0 || layer_count > 256) {
		return 0xFFFFFFFFu;
	}
	for (uint32_t start = 0; start + layer_count <= 256; ++start) {
		bool fits = true;
		for (uint32_t offset = 0; offset != layer_count; ++offset) {
			if (tfx_web.atlas_layers_used[start + offset]) {
				fits = false;
				break;
			}
		}
		if (fits) {
			for (uint32_t offset = 0; offset != layer_count; ++offset) {
				tfx_web.atlas_layers_used[start + offset] = true;
			}
			return start;
		}
	}
	return 0xFFFFFFFFu;
}

tfxINTERNAL void tfx_web__free_atlas_layers(uint32_t first_layer, uint32_t layer_count) {
	for (uint32_t offset = 0; offset != layer_count; ++offset) {
		uint32_t layer = first_layer + offset;
		if (layer < 256) {
			tfx_web.atlas_layers_used[layer] = false;
		}
	}
}

tfxINTERNAL void tfx_web__rebase_shapes_atlas_layer(tfx_impl_shapes_t *shapes, tfx_impl_atlas_t *atlas, uint32_t first_layer) {
	atlas->first_layer = first_layer;
	if (first_layer == 0) {
		return;
	}
	for (tfxU32 shape_index = 0; shape_index != shapes->count; ++shape_index) {
		tfx_impl_shape_t *shape = shapes->shapes[shape_index];
		if (!shape || !shape->regions) {
			continue;
		}
		for (tfxU32 frame = 0; frame != shape->frame_count; ++frame) {
			shape->regions[frame].layer += first_layer;
		}
	}
}

tfxINTERNAL void tfx_web__ensure_trail_white_shape(uint32_t atlas_layer_size, tfx_web_atlas_upload_t *out_upload) {
	if (!tfx_GetTrailLibrary()) {
		return;
	}
	if (tfx_web.trail_white_owned) {
		return;
	}
	if (tfx_web.trail_white_library_id != 0 && tfx_web__get_library_slot(tfx_web.trail_white_library_id)) {
		return;
	}
	if (tfx_web.trail_white_baked_id != 0 && tfx_web__get_baked_slot(tfx_web.trail_white_baked_id)) {
		return;
	}
	for (uint32_t index = 0; index != TFX_WEB_MAX_LIBRARIES; ++index) {
		if (tfx_web.libraries[index].active && tfx_web.libraries[index].shapes.white_shape && tfx_web.libraries[index].shapes.white_shape->regions) {
			tfx_impl_RegisterTrailWhiteShape(&tfx_web.libraries[index].shapes);
			tfx_web.trail_white_library_id = index + 1;
			tfx_UpdateGlobalGPUData();
			return;
		}
	}
	for (uint32_t index = 0; index != TFX_WEB_MAX_BAKED_MANAGERS; ++index) {
		if (tfx_web.baked_managers[index].active && tfx_web.baked_managers[index].shapes.white_shape && tfx_web.baked_managers[index].shapes.white_shape->regions) {
			tfx_impl_RegisterTrailWhiteShape(&tfx_web.baked_managers[index].shapes);
			tfx_web.trail_white_baked_id = index + 1;
			tfx_UpdateGlobalGPUData();
			return;
		}
	}
	if (!atlas_layer_size) {
		return;
	}
	//No loaded library has a packed white shape yet; allocate a dedicated 1-layer white atlas for standalone trails
	tfx_impl_RegisterTrailWhiteShape(&tfx_web.trail_white_shapes);
	if (!tfx_web.trail_white_shapes.white_shape) {
		return;
	}
	if (!tfx_impl_BuildShapeAtlas(&tfx_web.trail_white_shapes, &tfx_web.trail_white_atlas, 0, atlas_layer_size)) {
		tfx_impl_FreeShapes(&tfx_web.trail_white_shapes);
		return;
	}
	uint32_t allocated_first = tfx_web__allocate_atlas_layers(tfx_web.trail_white_atlas.layer_count);
	if (allocated_first == 0xFFFFFFFFu) {
		tfx_impl_FreeAtlasPixels(&tfx_web.trail_white_atlas);
		tfx_impl_FreeShapes(&tfx_web.trail_white_shapes);
		return;
	}
	tfx_web__rebase_shapes_atlas_layer(&tfx_web.trail_white_shapes, &tfx_web.trail_white_atlas, allocated_first);
	tfx_impl_RegisterTrailWhiteShape(&tfx_web.trail_white_shapes);
	tfx_web.trail_white_owned = true;
	tfx_UpdateGlobalGPUData();
	if (out_upload) {
		out_upload->pixels_ptr = tfx_web__ptr_u32(tfx_web.trail_white_atlas.pixels);
		out_upload->layer_size = tfx_web.trail_white_atlas.layer_size;
		out_upload->first_layer = tfx_web.trail_white_atlas.first_layer;
		out_upload->layer_count = tfx_web.trail_white_atlas.layer_count;
		out_upload->handle_id = 0;
	}
}

tfxINTERNAL bool tfx_web__ensure_key_ranges(uint32_t needed) {
	if (needed <= tfx_web.key_ranges_capacity) {
		return true;
	}
	uint32_t capacity = needed + needed / 2 + 16;
	tfx_web_key_range_t *grown = (tfx_web_key_range_t *)realloc(tfx_web.key_ranges, sizeof(tfx_web_key_range_t) * capacity);
	if (!grown) {
		return false;
	}
	tfx_web.key_ranges = grown;
	tfx_web.key_ranges_capacity = capacity;
	return true;
}

tfxINTERNAL bool tfx_web__ensure_ribbon_buckets(tfx_web_ribbon_bucket_t **buckets, uint32_t *capacity_out, uint32_t needed) {
	if (needed <= *capacity_out) {
		return true;
	}
	uint32_t capacity = needed + needed / 2 + 16;
	tfx_web_ribbon_bucket_t *grown = (tfx_web_ribbon_bucket_t *)realloc(*buckets, sizeof(tfx_web_ribbon_bucket_t) * capacity);
	if (!grown) {
		return false;
	}
	*buckets = grown;
	*capacity_out = capacity;
	return true;
}

tfxINTERNAL void tfx_web__collect_descriptor_paths(tfx_effect_descriptor descriptor, tfx_effect_descriptor_type target_type, char *buffer, uint32_t buffer_size, uint32_t *written) {
	tfx_effect_descriptor_type type = tfx_GetDescriptorType(descriptor);
	if (type == target_type) {
		const char *path = tfx_GetDescriptorPath(descriptor);
		if (path && path[0]) {
			uint32_t length = (uint32_t)strlen(path);
			if (buffer && *written + length + 1 < buffer_size) {
				memcpy(buffer + *written, path, length);
				buffer[*written + length] = '\n';
			}
			*written += length + 1;
		}
		return;
	}
	if (type == tfxFolder) {
		tfxU32 count = tfx_GetDescriptorChildCount(descriptor);
		for (tfxU32 index = 0; index != count; ++index) {
			tfx_web__collect_descriptor_paths(tfx_GetDescriptorChild(descriptor, index), target_type, buffer, buffer_size, written);
		}
	}
}

tfxINTERNAL tfx_effect_descriptor tfx_web__find_first_ribbon_in_effect(tfx_library library, const char *effect_path) {
	if (!effect_path || !effect_path[0]) {
		return NULL;
	}
	tfx_effect_descriptor descriptor = tfx_GetLibraryDescriptor(library, effect_path);
	if (!descriptor) {
		return NULL;
	}
	if (tfx_GetDescriptorType(descriptor) == tfxRibbonType) {
		return descriptor;
	}
	tfxU32 count = tfx_GetDescriptorChildCount(descriptor);
	for (tfxU32 index = 0; index != count; ++index) {
		tfx_effect_descriptor child = tfx_GetDescriptorChild(descriptor, index);
		if (tfx_GetDescriptorType(child) == tfxRibbonType) {
			return child;
		}
	}
	return NULL;
}

//--- Lifecycle_and_ABI

TFX_WEB_EXPORT uint32_t tfx_web_GetABILayoutPointer(void) {
	tfx_web.abi_layout.abi_version = TFX_WEB_ABI_VERSION;
	tfx_web.abi_layout.sizeof_atlas_upload = sizeof(tfx_web_atlas_upload_t);
	tfx_web.abi_layout.sizeof_color_ramp_layer = sizeof(tfx_web_color_ramp_layer_t);
	tfx_web.abi_layout.sizeof_key_range = sizeof(tfx_web_key_range_t);
	tfx_web.abi_layout.sizeof_ribbon_bucket = sizeof(tfx_web_ribbon_bucket_t);
	tfx_web.abi_layout.sizeof_frame_snapshot = sizeof(tfx_web_frame_snapshot_t);
	tfx_web.abi_layout.sizeof_baked_static = sizeof(tfx_web_baked_static_t);
	tfx_web.abi_layout.sizeof_baked_snapshot = sizeof(tfx_web_baked_snapshot_t);
	tfx_web.abi_layout.sizeof_diagnostics = sizeof(tfx_web_diagnostics_t);
	tfx_web.abi_layout.sizeof_global_force_params = sizeof(tfx_web_global_force_params_t);
	tfx_web.abi_layout.sizeof_trail_style_params = sizeof(tfx_web_trail_style_params_t);
	tfx_web.abi_layout.offsetof_ribbon_lerp = (uint32_t)offsetof(tfx_ribbon_bucket_globals_t, lerp);
	return tfx_web__ptr_u32(&tfx_web.abi_layout);
}

TFX_WEB_EXPORT uint32_t tfx_web_Init(uint32_t memory_pool_bytes) {
	if (tfx_web.initialised) {
		return 1;
	}
	memset(&tfx_web, 0, sizeof(tfx_web));
	size_t pool_size = memory_pool_bytes ? (size_t)memory_pool_bytes : (size_t)(32u * 1024u * 1024u);
	//Single-threaded WASM SIMD128: pass 1 thread so no worker threads or SharedArrayBuffer are needed
	tfx_BeginTimelineFX(1, pool_size);
	tfx_SetPrintCallback(tfx_web__print_callback, NULL);
	tfx_web.initialised = true;
	return 1;
}

TFX_WEB_EXPORT void tfx_web_Shutdown(void) {
	if (!tfx_web.initialised) {
		return;
	}
	tfx_impl_ClearTrailWhiteShape();
	if (tfx_web.trail_white_owned) {
		tfx_impl_FreeAtlasPixels(&tfx_web.trail_white_atlas);
		tfx_impl_FreeShapes(&tfx_web.trail_white_shapes);
		tfx_web.trail_white_owned = false;
	}
	for (uint32_t index = 0; index != TFX_WEB_MAX_STAGES; ++index) {
		if (tfx_web.stages[index].active) {
			tfx_FreeStage(tfx_web.stages[index].stage);
			tfx_impl_FreeRibbonStaging(&tfx_web.stages[index].ribbon_staging);
			tfx_web.stages[index].active = false;
		}
	}
	for (uint32_t index = 0; index != TFX_WEB_MAX_TEMPLATES; ++index) {
		if (tfx_web.templates[index].active) {
			tfx_FreeEffectTemplate(tfx_web.templates[index].effect_template);
			tfx_web.templates[index].active = false;
		}
	}
	for (uint32_t index = 0; index != TFX_WEB_MAX_BAKED_MANAGERS; ++index) {
		if (tfx_web.baked_managers[index].active) {
			tfx_web_baked_slot_t *slot = &tfx_web.baked_managers[index];
			if (slot->baked_shapes) {
				tfx_FreeGPUShapesList(slot->baked_shapes);
			}
			tfx_FreeAnimationManager(slot->manager);
			tfx_impl_FreeAtlasPixels(&slot->atlas);
			tfx_impl_FreeShapes(&slot->shapes);
			free(slot->emitters_staging);
			slot->active = false;
		}
	}
	for (uint32_t index = 0; index != TFX_WEB_MAX_LIBRARIES; ++index) {
		if (tfx_web.libraries[index].active) {
			tfx_FreeLibrary(tfx_web.libraries[index].library);
			tfx_impl_FreeAtlasPixels(&tfx_web.libraries[index].atlas);
			tfx_impl_FreeShapes(&tfx_web.libraries[index].shapes);
			tfx_web.libraries[index].active = false;
		}
	}
	tfx_EndTimelineFX();
	free(tfx_web.key_ranges);
	free(tfx_web.gpu_upload_staging);
	free(tfx_web.gpu_dispatch_slot_counts);
	free(tfx_web.gpu_dispatch_keys);
	free(tfx_web.live_ribbon_buckets);
	free(tfx_web.baked_ribbon_buckets);
	memset(&tfx_web, 0, sizeof(tfx_web));
}

TFX_WEB_EXPORT uint32_t tfx_web_Alloc(uint32_t bytes) {
	void *memory = malloc(bytes ? bytes : 1);
	return tfx_web__ptr_u32(memory);
}

TFX_WEB_EXPORT void tfx_web_Free(uint32_t pointer) {
	free((void *)(uintptr_t)pointer);
}

TFX_WEB_EXPORT uint32_t tfx_web_GetLogPointer(void) {
	return tfx_web__ptr_u32(tfx_web.log_buffer);
}

TFX_WEB_EXPORT uint32_t tfx_web_GetLogLength(void) {
	return tfx_web.log_length;
}

TFX_WEB_EXPORT void tfx_web_ClearLogs(void) {
	tfx_web.log_length = 0;
	tfx_web.log_buffer[0] = '\0';
}

TFX_WEB_EXPORT uint32_t tfx_web_GetMemoryInUseBytes(void) {
	size_t bytes = 0;
	tfxU32 blocks = 0;
	tfx_GetMemoryInUse(&bytes, &blocks);
	return (uint32_t)bytes;
}

TFX_WEB_EXPORT void tfx_web_SetGPUSizingUpdateRate(float updates_per_second) {
	tfx_SetGPUSizingUpdateRate(updates_per_second);
}

//--- Libraries

TFX_WEB_EXPORT uint32_t tfx_web_LoadLibraryFromMemory(uint32_t data_ptr, uint32_t size, uint32_t atlas_layer_size, uint32_t out_atlas_ptr) {
	if (!tfx_web.initialised || !data_ptr || size == 0) {
		return 0;
	}
	uint32_t free_index = TFX_WEB_MAX_LIBRARIES;
	for (uint32_t index = 0; index != TFX_WEB_MAX_LIBRARIES; ++index) {
		if (!tfx_web.libraries[index].active) {
			free_index = index;
			break;
		}
	}
	if (free_index == TFX_WEB_MAX_LIBRARIES) {
		tfx_Print("TimelineFX web bridge: library table is full (%u max)", TFX_WEB_MAX_LIBRARIES);
		return 0;
	}

	tfx_web_library_slot_t *slot = &tfx_web.libraries[free_index];
	memset(slot, 0, sizeof(tfx_web_library_slot_t));
	slot->library = tfx_LoadEffectLibraryFromMemory((const void *)(uintptr_t)data_ptr, size, tfx_impl_ShapeLoader, tfx_impl_GetUV, &slot->shapes);
	if (!slot->library) {
		tfx_impl_FreeShapes(&slot->shapes);
		return 0;
	}
	tfxErrorFlags errors = tfx_GetLibraryErrorStatus(slot->library) & ~(tfxErrorCode_file_version_out_of_date | tfxErrorCode_shapes_changed_on_disk);
	if (errors != 0) {
		tfx_FreeLibrary(slot->library);
		tfx_impl_FreeShapes(&slot->shapes);
		memset(slot, 0, sizeof(tfx_web_library_slot_t));
		return 0;
	}
	if (slot->shapes.count > 0) {
		if (!tfx_impl_BuildShapeAtlas(&slot->shapes, &slot->atlas, 0, atlas_layer_size)) {
			tfx_FreeLibrary(slot->library);
			tfx_impl_FreeShapes(&slot->shapes);
			memset(slot, 0, sizeof(tfx_web_library_slot_t));
			return 0;
		}
		uint32_t allocated_first = tfx_web__allocate_atlas_layers(slot->atlas.layer_count);
		if (allocated_first == 0xFFFFFFFFu) {
			tfx_FreeLibrary(slot->library);
			tfx_impl_FreeAtlasPixels(&slot->atlas);
			tfx_impl_FreeShapes(&slot->shapes);
			memset(slot, 0, sizeof(tfx_web_library_slot_t));
			return 0;
		}
		tfx_web__rebase_shapes_atlas_layer(&slot->shapes, &slot->atlas, allocated_first);
		tfx_UpdateLibraryGPUImageData(slot->library);
	}
	slot->active = true;
	tfx_web__ensure_trail_white_shape(0, NULL);
	tfx_UpdateGlobalGPUData();

	if (out_atlas_ptr) {
		tfx_web_atlas_upload_t *upload = (tfx_web_atlas_upload_t *)(uintptr_t)out_atlas_ptr;
		upload->pixels_ptr = tfx_web__ptr_u32(slot->atlas.pixels);
		upload->layer_size = slot->atlas.layer_size;
		upload->first_layer = slot->atlas.first_layer;
		upload->layer_count = slot->atlas.layer_count;
		upload->handle_id = free_index + 1;
	}
	return free_index + 1;
}

TFX_WEB_EXPORT void tfx_web_FreeLibraryAtlasPixels(uint32_t library_id) {
	tfx_web_library_slot_t *slot = tfx_web__get_library_slot(library_id);
	if (slot) {
		tfx_impl_FreeAtlasPixels(&slot->atlas);
	}
}

TFX_WEB_EXPORT void tfx_web_FreeLibrary(uint32_t library_id) {
	tfx_web_library_slot_t *slot = tfx_web__get_library_slot(library_id);
	if (!slot) {
		return;
	}
	//Free templates belonging to this library and bump generation so stale handles cannot free a reused slot
	for (uint32_t index = 0; index != TFX_WEB_MAX_TEMPLATES; ++index) {
		if (tfx_web.templates[index].active && tfx_web.templates[index].library_id == library_id) {
			tfx_FreeEffectTemplate(tfx_web.templates[index].effect_template);
			tfx_web.templates[index].effect_template = NULL;
			tfx_web.templates[index].library_id = 0;
			tfx_web.templates[index].active = false;
			tfx_web.templates[index].generation = tfx_web__next_generation(tfx_web.templates[index].generation);
		}
	}
	if (tfx_web.trail_white_library_id == library_id) {
		tfx_impl_ClearTrailWhiteShape();
		tfx_web.trail_white_library_id = 0;
	}
	tfx_web__free_atlas_layers(slot->atlas.first_layer, slot->atlas.layer_count);
	tfx_FreeLibrary(slot->library);
	tfx_impl_FreeAtlasPixels(&slot->atlas);
	tfx_impl_FreeShapes(&slot->shapes);
	memset(slot, 0, sizeof(tfx_web_library_slot_t));
	tfx_web__ensure_trail_white_shape(0, NULL);
	tfx_UpdateGlobalGPUData();
}

TFX_WEB_EXPORT uint32_t tfx_web_GetLibraryEffectPaths(uint32_t library_id, uint32_t buffer_ptr, uint32_t buffer_size) {
	tfx_web_library_slot_t *slot = tfx_web__get_library_slot(library_id);
	if (!slot) {
		return 0;
	}
	char *buffer = buffer_ptr ? (char *)(uintptr_t)buffer_ptr : NULL;
	uint32_t written = 0;
	tfxU32 count = tfx_GetLibraryRootDescriptorCount(slot->library);
	for (tfxU32 index = 0; index != count; ++index) {
		tfx_web__collect_descriptor_paths(tfx_GetLibraryRootDescriptor(slot->library, index), tfxEffectType, buffer, buffer_size, &written);
	}
	if (buffer && buffer_size > 0) {
		uint32_t end = written < buffer_size ? written : buffer_size - 1;
		buffer[end] = '\0';
	}
	return written + 1;
}

TFX_WEB_EXPORT uint32_t tfx_web_GetLibraryTrailPaths(uint32_t library_id, uint32_t buffer_ptr, uint32_t buffer_size) {
	tfx_web_library_slot_t *slot = tfx_web__get_library_slot(library_id);
	if (!slot) {
		return 0;
	}
	char *buffer = buffer_ptr ? (char *)(uintptr_t)buffer_ptr : NULL;
	uint32_t written = 0;
	tfxU32 count = tfx_GetLibraryRootDescriptorCount(slot->library);
	for (tfxU32 index = 0; index != count; ++index) {
		tfx_web__collect_descriptor_paths(tfx_GetLibraryRootDescriptor(slot->library, index), tfxTrailType, buffer, buffer_size, &written);
	}
	if (buffer && buffer_size > 0) {
		uint32_t end = written < buffer_size ? written : buffer_size - 1;
		buffer[end] = '\0';
	}
	return written + 1;
}

TFX_WEB_EXPORT uint32_t tfx_web_DescribeLibrary(uint32_t library_id, uint32_t buffer_ptr, uint32_t buffer_size) {
	tfx_web_library_slot_t *slot = tfx_web__get_library_slot(library_id);
	if (!slot) {
		return 0;
	}
	return tfx_DescribeLibrary(slot->library, buffer_ptr ? (char *)(uintptr_t)buffer_ptr : NULL, buffer_size);
}

TFX_WEB_EXPORT uint32_t tfx_web_GetEffectApproximateBounds(uint32_t library_id, const char *path, uint32_t out_min_max_ptr) {
	tfx_web_library_slot_t *slot = tfx_web__get_library_slot(library_id);
	if (!slot || !path || !out_min_max_ptr) {
		return 0;
	}
	tfx_effect_descriptor effect = tfx_GetLibraryDescriptor(slot->library, path);
	if (!effect) {
		return 0;
	}
	float *out_floats = (float *)(uintptr_t)out_min_max_ptr;
	return tfx_GetEffectApproximateBounds(effect, out_floats, out_floats + 3) ? 1u : 0u;
}

TFX_WEB_EXPORT uint32_t tfx_web_GetLayerCount(uint32_t library_id) {
	tfx_web_library_slot_t *slot = tfx_web__get_library_slot(library_id);
	tfx_library library = slot ? slot->library : tfx_web__first_active_library();
	if (!library) {
		library = tfx_GetTrailLibrary();
	}
	return library ? tfx_GetLayerCount(library) : 0;
}

TFX_WEB_EXPORT uint32_t tfx_web_GetLayerFlags(uint32_t library_id, uint32_t layer) {
	tfx_web_library_slot_t *slot = tfx_web__get_library_slot(library_id);
	tfx_library library = slot ? slot->library : tfx_web__first_active_library();
	if (!library) {
		library = tfx_GetTrailLibrary();
	}
	return library && layer < tfxLAYERS ? tfx_GetLayerFlags(library, layer) : 0;
}

TFX_WEB_EXPORT uint32_t tfx_web_GetLayerName(uint32_t library_id, uint32_t layer) {
	tfx_web_library_slot_t *slot = tfx_web__get_library_slot(library_id);
	tfx_library library = slot ? slot->library : tfx_web__first_active_library();
	if (!library) {
		library = tfx_GetTrailLibrary();
	}
	if (!library || layer >= tfxLAYERS) {
		return 0;
	}
	const char *name = tfx_GetLayerName(library, layer);
	return name ? tfx_web__ptr_u32(name) : 0;
}

//--- Stages

TFX_WEB_EXPORT uint32_t tfx_web_CreateStage(uint32_t max_particles, uint32_t gpu_particle_capacity, uint32_t max_effects, uint32_t max_ribbon_segments, uint32_t auto_order_effects) {
	if (!tfx_web.initialised) {
		return 0;
	}
	uint32_t free_index = TFX_WEB_MAX_STAGES;
	for (uint32_t index = 0; index != TFX_WEB_MAX_STAGES; ++index) {
		if (!tfx_web.stages[index].active) {
			free_index = index;
			break;
		}
	}
	if (free_index == TFX_WEB_MAX_STAGES) {
		return 0;
	}
	tfx_stage_info_t info = tfx_CreateStageInfo(tfxStageSetup_none);
	if (max_particles > 0) {
		info.max_particles = max_particles;
	}
	if (max_effects > 0) {
		info.max_effects = max_effects;
	}
	if (max_ribbon_segments > 0) {
		info.max_ribbon_segments = max_ribbon_segments;
	}
	info.gpu_particle_capacity = gpu_particle_capacity;
	info.auto_order_effects = auto_order_effects != 0;
	info.double_buffer_sprites = true;
	info.dynamic_sprite_allocation = true;
	//Always use global library indexes so one set of GPU buffers renders all loaded libraries and standalone trails
	info.global_library_indexes = true;

	tfx_stage stage = tfx_CreateStage(info);
	if (!stage) {
		return 0;
	}
	memset(&tfx_web.stages[free_index], 0, sizeof(tfx_web_stage_slot_t));
	tfx_web.stages[free_index].stage = stage;
	tfx_web.stages[free_index].active = true;
	return free_index + 1;
}

TFX_WEB_EXPORT void tfx_web_FreeStage(uint32_t stage_id) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (!slot) {
		return;
	}
	tfx_FreeStage(slot->stage);
	tfx_impl_FreeRibbonStaging(&slot->ribbon_staging);
	memset(slot, 0, sizeof(tfx_web_stage_slot_t));
}

TFX_WEB_EXPORT void tfx_web_SetStageCamera(uint32_t stage_id, float front_x, float front_y, float front_z, float pos_x, float pos_y, float pos_z) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (!slot) {
		return;
	}
	const float front[3] = { front_x, front_y, front_z };
	const float position[3] = { pos_x, pos_y, pos_z };
	tfx_SetStageCamera(slot->stage, front, position);
}

TFX_WEB_EXPORT void tfx_web_SetStageLODDistanceScale(uint32_t stage_id, float scale) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot) {
		tfx_SetStageLODDistanceScale(slot->stage, scale);
	}
}

TFX_WEB_EXPORT void tfx_web_UpdateStage(uint32_t stage_id, double elapsed_milliseconds) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot) {
		tfx_UpdateStage(slot->stage, elapsed_milliseconds);
	}
}

TFX_WEB_EXPORT void tfx_web_UpdateStageSubSteps(uint32_t stage_id, double step_length_milliseconds, uint32_t step_count) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && step_count > 0) {
		tfx_UpdateStageSubSteps(slot->stage, step_length_milliseconds, step_count);
	}
}

TFX_WEB_EXPORT float tfx_web_GetStageInterpolation(uint32_t stage_id, float alpha, float tick_length) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	return slot ? tfx_GetStageInterpolation(slot->stage, alpha, tick_length) : 0.f;
}

TFX_WEB_EXPORT void tfx_web_ClearStage(uint32_t stage_id, uint32_t free_particle_banks) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot) {
		tfx_ClearStage(slot->stage, free_particle_banks != 0);
	}
}

TFX_WEB_EXPORT void tfx_web_SoftExpireAll(uint32_t stage_id) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot) {
		tfx_SoftExpireAll(slot->stage);
	}
}

TFX_WEB_EXPORT uint32_t tfx_web_GetRibbonCount(uint32_t stage_id) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	return slot ? tfx_GetRibbonCount(slot->stage) : 0;
}

TFX_WEB_EXPORT void tfx_web_SetStageGlobalForcesEnabled(uint32_t stage_id, uint32_t enabled) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot) {
		tfx_SetStageGlobalForcesEnabled(slot->stage, enabled != 0);
	}
}

TFX_WEB_EXPORT uint32_t tfx_web_GetStageGlobalForcesEnabled(uint32_t stage_id) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	return (slot && tfx_StageGlobalForcesEnabled(slot->stage)) ? 1u : 0u;
}

TFX_WEB_EXPORT uint32_t tfx_web_GetStageDiagnosticsPointer(uint32_t stage_id) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	memset(&tfx_web.diagnostics, 0, sizeof(tfx_web.diagnostics));
	if (slot) {
		tfx_stage_diagnostics_t diagnostics = tfx_GetStageDiagnostics(slot->stage);
		tfx_web.diagnostics.effect_count = diagnostics.effect_count;
		tfx_web.diagnostics.emitter_count = diagnostics.emitter_count;
		tfx_web.diagnostics.cpu_particles = diagnostics.cpu_particles;
		tfx_web.diagnostics.global_force_count = diagnostics.global_force_count;
		tfx_web.diagnostics.gpu_capacity = diagnostics.gpu.capacity;
		tfx_web.diagnostics.gpu_allocated = diagnostics.gpu.allocated;
		tfx_web.diagnostics.gpu_slots_in_use = diagnostics.gpu.slots_in_use;
		tfx_web.diagnostics.gpu_estimated_live = diagnostics.gpu.estimated_live_particles;
		tfx_web.diagnostics.gpu_ring_count = diagnostics.gpu.ring_count;
		tfx_web.diagnostics.gpu_blocked_emitters = diagnostics.gpu.blocked_emitters;
		tfx_web.diagnostics.gpu_dropped_spawns_low = (uint32_t)(diagnostics.gpu.dropped_spawns & 0xFFFFFFFFull);
		tfx_web.diagnostics.gpu_dropped_spawns_high = (uint32_t)(diagnostics.gpu.dropped_spawns >> 32);
	}
	return tfx_web__ptr_u32(&tfx_web.diagnostics);
}

TFX_WEB_EXPORT uint32_t tfx_web_DescribeStage(uint32_t stage_id, uint32_t buffer_ptr, uint32_t buffer_size) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (!slot) {
		return 0;
	}
	return tfx_DescribeStage(slot->stage, buffer_ptr ? (char *)(uintptr_t)buffer_ptr : NULL, buffer_size);
}

//--- Templates_and_Effects

TFX_WEB_EXPORT uint32_t tfx_web_CreateTemplate(uint32_t library_id, const char *effect_path) {
	tfx_web_library_slot_t *library_slot = tfx_web__get_library_slot(library_id);
	if (!library_slot || !effect_path) {
		return 0;
	}
	uint32_t free_index = TFX_WEB_MAX_TEMPLATES;
	for (uint32_t index = 0; index != TFX_WEB_MAX_TEMPLATES; ++index) {
		if (!tfx_web.templates[index].active) {
			free_index = index;
			break;
		}
	}
	if (free_index == TFX_WEB_MAX_TEMPLATES) {
		return 0;
	}
	tfx_effect_template effect_template = tfx_CreateEffectTemplate(library_slot->library, effect_path);
	if (!effect_template) {
		return 0;
	}
	tfx_web_template_slot_t *slot = &tfx_web.templates[free_index];
	slot->effect_template = effect_template;
	slot->library_id = library_id;
	if (slot->generation == 0) {
		slot->generation = 1;
	}
	slot->active = true;
	return tfx_web__make_template_id(free_index, slot->generation);
}

TFX_WEB_EXPORT void tfx_web_FreeTemplate(uint32_t template_id) {
	tfx_web_template_slot_t *slot = tfx_web__get_template_slot(template_id);
	if (!slot) {
		return;
	}
	tfx_FreeEffectTemplate(slot->effect_template);
	slot->effect_template = NULL;
	slot->library_id = 0;
	slot->active = false;
	slot->generation = tfx_web__next_generation(slot->generation);
}

TFX_WEB_EXPORT void tfx_web_SetTemplateWarmupTime(uint32_t template_id, float milliseconds) {
	tfx_web_template_slot_t *slot = tfx_web__get_template_slot(template_id);
	if (slot) {
		tfx_SetEffectTemplateWarmupTime(slot->effect_template, milliseconds);
	}
}

TFX_WEB_EXPORT uint32_t tfx_web_SetTemplateGPUCapacityForLocations(uint32_t template_id, uint32_t location_count) {
	tfx_web_template_slot_t *slot = tfx_web__get_template_slot(template_id);
	return slot ? tfx_SetTemplateGPUCapacityForLocations(slot->effect_template, location_count) : 0;
}

TFX_WEB_EXPORT uint32_t tfx_web_GetTemplateGPUPoolSlots(uint32_t template_id) {
	tfx_web_template_slot_t *slot = tfx_web__get_template_slot(template_id);
	return slot ? tfx_GetTemplateGPUPoolSlots(slot->effect_template) : 0;
}

TFX_WEB_EXPORT uint32_t tfx_web_EffectTemplateSpawnsAtUserLocations(uint32_t template_id) {
	tfx_web_template_slot_t *slot = tfx_web__get_template_slot(template_id);
	return (slot && tfx_EffectTemplateSpawnsAtUserLocations(slot->effect_template)) ? 1u : 0u;
}

TFX_WEB_EXPORT float tfx_web_GetEffectLifetime(uint32_t template_id) {
	tfx_web_template_slot_t *slot = tfx_web__get_template_slot(template_id);
	return slot ? tfx_GetEffectLifetime(slot->effect_template) : 0.f;
}

TFX_WEB_EXPORT uint32_t tfx_web_GetBookmarkIndex(uint32_t template_id, const char *name) {
	tfx_web_template_slot_t *slot = tfx_web__get_template_slot(template_id);
	return (slot && name) ? tfx_GetBookmarkIndex(slot->effect_template, name) : 0xFFFFFFFFu;
}

TFX_WEB_EXPORT uint32_t tfx_web_AddEffect(uint32_t stage_id, uint32_t template_id) {
	tfx_web_stage_slot_t *stage_slot = tfx_web__get_stage_slot(stage_id);
	tfx_web_template_slot_t *template_slot = tfx_web__get_template_slot(template_id);
	if (!stage_slot || !template_slot) {
		return 0;
	}
	tfxEffectID effect_id = tfx_AddEffectTemplateToStage(stage_slot->stage, template_slot->effect_template);
	return tfx_EffectIDIsValid(effect_id) ? effect_id : 0;
}

TFX_WEB_EXPORT void tfx_web_SetEffectPosition(uint32_t stage_id, uint32_t effect_id, float x, float y, float z) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && effect_id) {
		tfx_SetEffectPosition(slot->stage, effect_id, x, y, z);
	}
}

TFX_WEB_EXPORT void tfx_web_TeleportEffect(uint32_t stage_id, uint32_t effect_id, float x, float y, float z) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && effect_id) {
		tfx_TeleportEffect(slot->stage, effect_id, x, y, z);
	}
}

TFX_WEB_EXPORT void tfx_web_SetEffectRotation(uint32_t stage_id, uint32_t effect_id, float x, float y, float z, float w) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && effect_id) {
		const float rotation[4] = { x, y, z, w };
		tfx_SetEffectRotation(slot->stage, effect_id, rotation);
	}
}

TFX_WEB_EXPORT void tfx_web_SetEffectDirection(uint32_t stage_id, uint32_t effect_id, float dx, float dy, float dz, uint32_t face) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && effect_id) {
		tfx_SetEffectDirection(slot->stage, effect_id, dx, dy, dz, (tfx_effect_face)face);
	}
}

TFX_WEB_EXPORT void tfx_web_PointEffectAt(uint32_t stage_id, uint32_t effect_id, float x, float y, float z, uint32_t face) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && effect_id) {
		tfx_PointEffectAt(slot->stage, effect_id, x, y, z, (tfx_effect_face)face);
	}
}

TFX_WEB_EXPORT void tfx_web_SetEffectEndpoints(uint32_t stage_id, uint32_t effect_id, float start_x, float start_y, float start_z, float end_x, float end_y, float end_z) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && effect_id) {
		tfx_SetEffectEndpoints(slot->stage, effect_id, start_x, start_y, start_z, end_x, end_y, end_z);
	}
}

TFX_WEB_EXPORT void tfx_web_TeleportEffectEndpoints(uint32_t stage_id, uint32_t effect_id, float start_x, float start_y, float start_z, float end_x, float end_y, float end_z) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && effect_id) {
		tfx_TeleportEffectEndpoints(slot->stage, effect_id, start_x, start_y, start_z, end_x, end_y, end_z);
	}
}

TFX_WEB_EXPORT void tfx_web_ClearEffectEndpoints(uint32_t stage_id, uint32_t effect_id) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && effect_id) {
		tfx_ClearEffectEndpoints(slot->stage, effect_id);
	}
}

TFX_WEB_EXPORT void tfx_web_SetEffectAmountMultiplier(uint32_t stage_id, uint32_t effect_id, float amount) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && effect_id) {
		tfx_SetEffectAmountMultiplier(slot->stage, effect_id, amount);
	}
}

TFX_WEB_EXPORT void tfx_web_SetEffectGPUKey(uint32_t stage_id, uint32_t effect_id, uint32_t key) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && effect_id) {
		tfx_SetEffectGPUKey(slot->stage, effect_id, key);
	}
}

TFX_WEB_EXPORT void tfx_web_SetEffectOverallScale(uint32_t stage_id, uint32_t effect_id, float scale) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && effect_id) {
		tfx_SetEffectOverallScale(slot->stage, effect_id, scale);
	}
}

TFX_WEB_EXPORT void tfx_web_SetEffectHue(uint32_t stage_id, uint32_t effect_id, float degrees) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && effect_id) {
		tfx_SetEffectHue(slot->stage, effect_id, degrees);
	}
}

TFX_WEB_EXPORT void tfx_web_SetEffectSortKey(uint32_t stage_id, uint32_t effect_id, uint32_t sort_key) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && effect_id) {
		tfx_SetEffectSortKey(slot->stage, effect_id, sort_key);
	}
}

TFX_WEB_EXPORT void tfx_web_SetEffectEnableGlobalForces(uint32_t stage_id, uint32_t effect_id, uint32_t enabled) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && effect_id) {
		tfx_SetEffectEnableGlobalForces(slot->stage, effect_id, enabled != 0);
	}
}

TFX_WEB_EXPORT void tfx_web_SoftExpireEffect(uint32_t stage_id, uint32_t effect_id) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && effect_id) {
		tfx_SoftExpireEffect(slot->stage, effect_id);
	}
}

TFX_WEB_EXPORT void tfx_web_HardExpireEffect(uint32_t stage_id, uint32_t effect_id) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && effect_id) {
		tfx_HardExpireEffect(slot->stage, effect_id);
	}
}

TFX_WEB_EXPORT uint32_t tfx_web_IsEffectActive(uint32_t stage_id, uint32_t effect_id) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (!slot || !effect_id) {
		return 0;
	}
	return tfx_IsEffectOnStage(slot->stage, effect_id) ? 1u : 0u;
}

TFX_WEB_EXPORT uint32_t tfx_web_IsEffectExpired(uint32_t stage_id, uint32_t effect_id) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (!slot || !effect_id) {
		return 1u;
	}
	return tfx_IsEffectExpired(slot->stage, effect_id) ? 1u : 0u;
}

TFX_WEB_EXPORT uint32_t tfx_web_IsBookmarkCrossed(uint32_t stage_id, uint32_t effect_id, uint32_t bookmark_index) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (!slot || !effect_id || bookmark_index >= tfxMAX_BOOKMARKS) {
		return 0;
	}
	return tfx_IsBookmarkCrossed(slot->stage, effect_id, bookmark_index) ? 1u : 0u;
}

//--- User_Spawn_Locations

TFX_WEB_EXPORT uint64_t tfx_web_AddSpawnLocation(uint32_t stage_id, uint32_t effect_id, float x, float y, float z, uint32_t flags) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (!slot || !effect_id) {
		return 0;
	}
	const float position[3] = { x, y, z };
	tfxSpawnLocationID location_id = tfx_AddSpawnLocation(slot->stage, effect_id, position, flags);
	return tfx_SpawnLocationIDIsValid(location_id) ? location_id : 0;
}

TFX_WEB_EXPORT uint64_t tfx_web_AddSpawnLocationEndpoints(uint32_t stage_id, uint32_t effect_id, float start_x, float start_y, float start_z, float end_x, float end_y, float end_z, uint32_t flags) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (!slot || !effect_id) {
		return 0;
	}
	tfxSpawnLocationID location_id = tfx_AddSpawnLocationEndpoints(slot->stage, effect_id, start_x, start_y, start_z, end_x, end_y, end_z, flags);
	return tfx_SpawnLocationIDIsValid(location_id) ? location_id : 0;
}

TFX_WEB_EXPORT void tfx_web_SetSpawnLocationEndpoints(uint32_t stage_id, uint64_t location_id, float start_x, float start_y, float start_z, float end_x, float end_y, float end_z) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && location_id) {
		tfx_SetSpawnLocationEndpoints(slot->stage, location_id, start_x, start_y, start_z, end_x, end_y, end_z);
	}
}

TFX_WEB_EXPORT void tfx_web_TeleportSpawnLocationEndpoints(uint32_t stage_id, uint64_t location_id, float start_x, float start_y, float start_z, float end_x, float end_y, float end_z) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && location_id) {
		tfx_TeleportSpawnLocationEndpoints(slot->stage, location_id, start_x, start_y, start_z, end_x, end_y, end_z);
	}
}

TFX_WEB_EXPORT void tfx_web_UpdateSpawnLocation(uint32_t stage_id, uint64_t location_id, float x, float y, float z) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && location_id) {
		const float position[3] = { x, y, z };
		tfx_UpdateSpawnLocation(slot->stage, location_id, position);
	}
}

TFX_WEB_EXPORT void tfx_web_TeleportSpawnLocation(uint32_t stage_id, uint64_t location_id, float x, float y, float z) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && location_id) {
		const float position[3] = { x, y, z };
		tfx_TeleportSpawnLocation(slot->stage, location_id, position);
	}
}

TFX_WEB_EXPORT void tfx_web_SetSpawnLocationRotation(uint32_t stage_id, uint64_t location_id, float x, float y, float z, float w) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && location_id) {
		const float rotation[4] = { x, y, z, w };
		tfx_SetSpawnLocationRotation(slot->stage, location_id, rotation);
	}
}

TFX_WEB_EXPORT void tfx_web_SetSpawnLocationDirection(uint32_t stage_id, uint64_t location_id, float dx, float dy, float dz, uint32_t face) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && location_id) {
		tfx_SetSpawnLocationDirection(slot->stage, location_id, dx, dy, dz, (tfx_effect_face)face);
	}
}

TFX_WEB_EXPORT void tfx_web_SetSpawnLocationMultipliers(uint32_t stage_id, uint64_t location_id, float life, float width, float height, float velocity, float spin, float intensity) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && location_id) {
		tfx_spawn_location_multipliers_t multipliers = tfx_CreateSpawnLocationMultipliers();
		multipliers.life = life;
		multipliers.particle_width = width;
		multipliers.particle_height = height;
		multipliers.velocity = velocity;
		multipliers.spin = spin;
		multipliers.intensity = intensity;
		tfx_SetSpawnLocationMultipliers(slot->stage, location_id, &multipliers);
	}
}

TFX_WEB_EXPORT void tfx_web_PauseSpawnLocation(uint32_t stage_id, uint64_t location_id) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && location_id) {
		tfx_PauseSpawnLocation(slot->stage, location_id);
	}
}

TFX_WEB_EXPORT void tfx_web_ResumeSpawnLocation(uint32_t stage_id, uint64_t location_id) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && location_id) {
		tfx_ResumeSpawnLocation(slot->stage, location_id);
	}
}

TFX_WEB_EXPORT void tfx_web_SoftExpireSpawnLocation(uint32_t stage_id, uint64_t location_id, float milliseconds) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && location_id) {
		tfx_SoftExpireSpawnLocation(slot->stage, location_id, milliseconds);
	}
}

TFX_WEB_EXPORT void tfx_web_RemoveSpawnLocation(uint32_t stage_id, uint64_t location_id) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && location_id) {
		tfx_RemoveSpawnLocation(slot->stage, location_id);
	}
}

TFX_WEB_EXPORT uint32_t tfx_web_IsSpawnLocationValid(uint32_t stage_id, uint64_t location_id) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	return (slot && location_id && tfx_SpawnLocationIsValid(slot->stage, location_id)) ? 1u : 0u;
}

TFX_WEB_EXPORT uint32_t tfx_web_IsSpawnLocationSpawning(uint32_t stage_id, uint64_t location_id) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	return (slot && location_id && tfx_SpawnLocationIsSpawning(slot->stage, location_id)) ? 1u : 0u;
}

//--- Global_Forces

tfxINTERNAL tfx_global_force_info_t tfx_web__unpack_force(const tfx_web_global_force_params_t *params) {
	tfx_global_force_info_t info = tfx_CreateGlobalForceInfo((tfx_global_force_type)params->type);
	info.enabled = params->enabled != 0;
	memcpy(info.position, params->position, sizeof(info.position));
	memcpy(info.direction, params->direction, sizeof(info.direction));
	memcpy(info.axis, params->axis, sizeof(info.axis));
	info.strength = params->strength;
	info.radius = params->radius;
	info.radial_ratio = params->radial_ratio;
	info.axial_ratio = params->axial_ratio;
	info.fluctuation = params->fluctuation;
	info.fluctuation_speed = params->fluctuation_speed;
	info.fluctuation_lobes = params->fluctuation_lobes;
	info.fluctuation_seed = params->fluctuation_seed;
	info.speed = params->speed;
	info.thickness = params->thickness;
	memcpy(info.profile, params->profile, sizeof(info.profile));
	info.profile_is_bezier = params->profile_is_bezier != 0;
	return info;
}

TFX_WEB_EXPORT uint32_t tfx_web_AddGlobalForce(uint32_t stage_id, uint32_t params_ptr) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (!slot || !params_ptr) {
		return 0;
	}
	tfx_global_force_info_t info = tfx_web__unpack_force((const tfx_web_global_force_params_t *)(uintptr_t)params_ptr);
	tfxGlobalForceID force_id = tfx_AddGlobalForce(slot->stage, &info);
	return tfx_GlobalForceIDIsValid(force_id) ? force_id : 0;
}

TFX_WEB_EXPORT void tfx_web_UpdateGlobalForce(uint32_t stage_id, uint32_t force_id, uint32_t params_ptr) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && force_id && params_ptr) {
		tfx_global_force_info_t info = tfx_web__unpack_force((const tfx_web_global_force_params_t *)(uintptr_t)params_ptr);
		tfx_UpdateGlobalForce(slot->stage, force_id, &info);
	}
}

TFX_WEB_EXPORT void tfx_web_TriggerGlobalForce(uint32_t stage_id, uint32_t force_id) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && force_id) {
		tfx_TriggerGlobalForce(slot->stage, force_id);
	}
}

TFX_WEB_EXPORT void tfx_web_RemoveGlobalForce(uint32_t stage_id, uint32_t force_id) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && force_id) {
		tfx_RemoveGlobalForce(slot->stage, force_id);
	}
}

//--- Ribbon_Trails

TFX_WEB_EXPORT uint32_t tfx_web_CreateTrailStyle(uint32_t params_ptr, const char *source_ribbon_path, uint32_t atlas_layer_size, uint32_t out_atlas_ptr) {
	if (out_atlas_ptr) {
		memset((void *)(uintptr_t)out_atlas_ptr, 0, sizeof(tfx_web_atlas_upload_t));
	}
	if (!tfx_web.initialised || !params_ptr) {
		return 0;
	}
	const tfx_web_trail_style_params_t *params = (const tfx_web_trail_style_params_t *)(uintptr_t)params_ptr;
	tfx_trail_style_info_t info = tfx_CreateTrailStyleInfo();
	if (params->library_id != 0) {
		tfx_web_library_slot_t *library_slot = tfx_web__get_library_slot(params->library_id);
		if (!library_slot) {
			return 0;
		}
		info.library = library_slot->library;
		info.shape_index = params->shape_index;
		if (source_ribbon_path && source_ribbon_path[0]) {
			info.source_ribbon = tfx_web__find_first_ribbon_in_effect(library_slot->library, source_ribbon_path);
		}
	}
	info.trail_time = params->trail_time;
	info.max_points = params->max_points;
	info.segment_count = params->segment_count;
	info.tessellation = params->tessellation;
	info.angle_type = (tfx_trail_angle_type)params->angle_type;
	info.uv_type = (tfx_trail_uv_type)params->uv_type;
	info.overlength_follows_live = params->overlength_follows_live != 0;
	info.width = params->width;
	info.intensity = params->intensity;
	info.uv_offset = params->uv_offset;
	info.uv_scale = params->uv_scale;
	info.uv_scroll = params->uv_scroll;
	info.min_speed = params->min_speed;
	info.full_width_speed = params->full_width_speed;
	info.min_width_scale = params->min_width_scale;
	info.min_intensity_speed = params->min_intensity_speed;
	info.max_intensity_speed = params->max_intensity_speed;
	info.min_intensity_scale = params->min_intensity_scale;
	info.stop_grace_time = params->stop_grace_time;
	info.alpha_threshold = params->alpha_threshold;
	info.roundness = params->roundness;
	info.layer = params->layer;
	info.sort_key = params->sort_key;
	memcpy(info.width_profile, params->width_profile, sizeof(info.width_profile));
	info.width_profile_is_bezier = params->width_profile_is_bezier != 0;
	memcpy(info.alpha_profile, params->alpha_profile, sizeof(info.alpha_profile));
	info.alpha_profile_is_bezier = params->alpha_profile_is_bezier != 0;
	memcpy(info.intensity_profile, params->intensity_profile, sizeof(info.intensity_profile));
	info.intensity_profile_is_bezier = params->intensity_profile_is_bezier != 0;
	uint32_t stop_count = params->color_stop_count <= tfxTRAIL_MAX_COLOR_STOPS ? params->color_stop_count : tfxTRAIL_MAX_COLOR_STOPS;
	info.color_stop_count = stop_count;
	for (uint32_t index = 0; index != stop_count; ++index) {
		info.color_stops[index].position = params->color_stop_positions[index];
		memcpy(info.color_stops[index].color, &params->color_stop_colors[index * 4], sizeof(float) * 4);
	}
	tfxTrailStyleID style_id = tfx_CreateTrailStyle(&info);
	if (!tfx_TrailStyleIDIsValid(style_id)) {
		return 0;
	}
	if (params->library_id == 0) {
		tfx_web__ensure_trail_white_shape(atlas_layer_size, out_atlas_ptr ? (tfx_web_atlas_upload_t *)(uintptr_t)out_atlas_ptr : NULL);
	}
	tfx_UpdateGlobalGPUData();
	return style_id;
}

TFX_WEB_EXPORT void tfx_web_FreeStandaloneTrailAtlasPixels(void) {
	tfx_impl_FreeAtlasPixels(&tfx_web.trail_white_atlas);
}

TFX_WEB_EXPORT uint32_t tfx_web_CreateTrailStyleFromLibrary(uint32_t library_id, const char *path) {
	tfx_web_library_slot_t *slot = tfx_web__get_library_slot(library_id);
	if (!slot || !path) {
		return 0;
	}
	tfxTrailStyleID style_id = tfx_CreateTrailStyleFromLibrary(slot->library, path);
	if (!tfx_TrailStyleIDIsValid(style_id)) {
		return 0;
	}
	tfx_UpdateGlobalGPUData();
	return style_id;
}

TFX_WEB_EXPORT void tfx_web_SetTrailStyleSortKey(uint32_t style_id, uint32_t sort_key) {
	if (style_id) {
		tfx_SetTrailStyleSortKey(style_id, sort_key);
	}
}

TFX_WEB_EXPORT void tfx_web_FreeTrailStyle(uint32_t style_id) {
	if (style_id) {
		tfx_FreeTrailStyle(style_id);
		tfx_UpdateGlobalGPUData();
	}
}

TFX_WEB_EXPORT uint32_t tfx_web_CreateTrail(uint32_t stage_id, uint32_t style_id, float x, float y, float z) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (!slot || !style_id) {
		return 0;
	}
	const float position[3] = { x, y, z };
	tfxTrailID trail_id = tfx_CreateTrail(slot->stage, style_id, position);
	return tfx_TrailIDIsValid(trail_id) ? trail_id : 0;
}

TFX_WEB_EXPORT uint32_t tfx_web_CreateBladeTrail(uint32_t stage_id, uint32_t style_id, float hx, float hy, float hz, float tx, float ty, float tz) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (!slot || !style_id) {
		return 0;
	}
	const float hilt[3] = { hx, hy, hz };
	const float tip[3] = { tx, ty, tz };
	tfxTrailID trail_id = tfx_CreateBladeTrail(slot->stage, style_id, hilt, tip);
	return tfx_TrailIDIsValid(trail_id) ? trail_id : 0;
}

TFX_WEB_EXPORT void tfx_web_UpdateTrail(uint32_t stage_id, uint32_t trail_id, float x, float y, float z) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && trail_id) {
		const float position[3] = { x, y, z };
		tfx_UpdateTrail(slot->stage, trail_id, position);
	}
}

TFX_WEB_EXPORT void tfx_web_UpdateBladeTrail(uint32_t stage_id, uint32_t trail_id, float hx, float hy, float hz, float tx, float ty, float tz) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && trail_id) {
		const float hilt[3] = { hx, hy, hz };
		const float tip[3] = { tx, ty, tz };
		tfx_UpdateBladeTrail(slot->stage, trail_id, hilt, tip);
	}
}

TFX_WEB_EXPORT void tfx_web_BreakTrail(uint32_t stage_id, uint32_t trail_id, float x, float y, float z) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && trail_id) {
		const float position[3] = { x, y, z };
		tfx_BreakTrail(slot->stage, trail_id, position);
	}
}

TFX_WEB_EXPORT void tfx_web_BreakBladeTrail(uint32_t stage_id, uint32_t trail_id, float hx, float hy, float hz, float tx, float ty, float tz) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && trail_id) {
		const float hilt[3] = { hx, hy, hz };
		const float tip[3] = { tx, ty, tz };
		tfx_BreakBladeTrail(slot->stage, trail_id, hilt, tip);
	}
}

TFX_WEB_EXPORT void tfx_web_DetachTrail(uint32_t stage_id, uint32_t trail_id) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && trail_id) {
		tfx_DetachTrail(slot->stage, trail_id);
	}
}

TFX_WEB_EXPORT void tfx_web_FreeTrail(uint32_t stage_id, uint32_t trail_id) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && trail_id) {
		tfx_FreeTrail(slot->stage, trail_id);
	}
}

TFX_WEB_EXPORT void tfx_web_SetTrailHue(uint32_t stage_id, uint32_t trail_id, float hue_degrees) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && trail_id) {
		tfx_SetTrailHue(slot->stage, trail_id, hue_degrees);
	}
}

TFX_WEB_EXPORT void tfx_web_SetTrailWidth(uint32_t stage_id, uint32_t trail_id, float width) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && trail_id) {
		tfx_SetTrailWidth(slot->stage, trail_id, width);
	}
}

TFX_WEB_EXPORT void tfx_web_SetTrailIntensity(uint32_t stage_id, uint32_t trail_id, float intensity) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot && trail_id) {
		tfx_SetTrailIntensity(slot->stage, trail_id, intensity);
	}
}

TFX_WEB_EXPORT void tfx_web_ClearTrails(uint32_t stage_id) {
	tfx_web_stage_slot_t *slot = tfx_web__get_stage_slot(stage_id);
	if (slot) {
		tfx_ClearTrails(slot->stage);
	}
}

//--- Frame_Gather

TFX_WEB_EXPORT uint32_t tfx_web_GetColorRampLayerInfoPointer(uint32_t layer) {
	memset(&tfx_web.color_ramp_layer, 0, sizeof(tfx_web.color_ramp_layer));
	tfxU32 count = tfx_GetGlobalColorRampLayerCount();
	if (layer < count) {
		tfx_web.color_ramp_layer.version = tfx_GetGlobalColorRampLayerVersion(layer);
		tfx_bitmap_t *bitmap = tfx_GetGlobalColorRampLayer(layer);
		if (bitmap) {
			tfxU32 width = (tfxU32)tfx_GetBitmapWidth(bitmap);
			tfxU32 height = (tfxU32)tfx_GetBitmapHeight(bitmap);
			tfx_web.color_ramp_layer.data_ptr = tfx_web__ptr_u32(tfx_GetBitmapData(bitmap));
			tfx_web.color_ramp_layer.width = width;
			tfx_web.color_ramp_layer.height = height;
			tfx_web.color_ramp_layer.bytes_per_pixel = (width && height) ? (uint32_t)(tfx_GetBitmapSize(bitmap) / ((size_t)width * height)) : 8;
			tfx_web.color_ramp_layer.valid = 1;
		}
	}
	return tfx_web__ptr_u32(&tfx_web.color_ramp_layer);
}

TFX_WEB_EXPORT uint32_t tfx_web_GatherStageFrame(uint32_t stage_id, uint32_t layer_library_id, uint32_t stage_updated, uint32_t fetch_gpu_particles) {
	tfx_web_frame_snapshot_t *snapshot = &tfx_web.frame_snapshot;
	memset(snapshot, 0, sizeof(tfx_web_frame_snapshot_t));
	tfx_web_stage_slot_t *stage_slot = tfx_web__get_stage_slot(stage_id);
	if (!stage_slot) {
		return tfx_web__ptr_u32(snapshot);
	}
	tfx_web_library_slot_t *library_slot = tfx_web__get_library_slot(layer_library_id);
	tfx_library layer_library = library_slot ? library_slot->library : tfx_web__first_active_library();
	if (!layer_library) {
		layer_library = tfx_GetTrailLibrary();
	}
	if (!layer_library) {
		return tfx_web__ptr_u32(snapshot);
	}

	tfx_impl_frame_t frame;
	tfx_impl_GatherFrame(stage_slot->stage, layer_library, stage_updated != 0, &stage_slot->ribbon_staging, fetch_gpu_particles != 0, &frame);

	snapshot->stage_updated = stage_updated ? 1u : 0u;
	snapshot->library_layer_count = frame.library_layer_count;
	for (uint32_t layer = 0; layer != frame.library_layer_count; ++layer) {
		tfx_web.layer_flags[layer] = frame.layer_flags[layer];
	}
	snapshot->layer_flags_ptr = tfx_web__ptr_u32(tfx_web.layer_flags);
	if (!stage_updated) {
		return tfx_web__ptr_u32(snapshot);
	}

	//Global library GPU buffers
	tfx_UpdateGlobalGPUData();
	snapshot->properties_ptr = tfx_web__ptr_u32(tfx_GetGlobalParticlePropertiesBuffer());
	snapshot->properties_bytes = (uint32_t)tfx_GetGlobalParticlePropertiesBufferSizeInBytes();
	snapshot->properties_version = tfx_GetGlobalParticlePropertiesVersion();
	tfx_gpu_shapes global_shapes = tfx_GetGlobalGPUShapes();
	snapshot->shapes_ptr = global_shapes ? tfx_web__ptr_u32(tfx_GetGPUShapesArray(global_shapes)) : 0;
	snapshot->shapes_bytes = global_shapes ? (uint32_t)(sizeof(tfx_gpu_image_data_t) * tfx_GetGPUShapesCount(global_shapes)) : 0;
	snapshot->shapes_version = tfx_GetGlobalGPUShapesVersion();
	snapshot->graph_lookups_ptr = tfx_web__ptr_u32(tfx_GetGPUGraphLookupsBuffer());
	snapshot->graph_lookups_bytes = (uint32_t)tfx_GetGPUGraphLookupsBufferSizeInBytes();
	snapshot->graph_lookups_version = tfx_GetGPUGraphLookupsVersion();
	snapshot->color_ramps_version = tfx_GetGlobalColorRampsVersion();
	snapshot->color_ramp_layer_count = tfx_GetGlobalColorRampLayerCount();

	//Instances and per-layer sort-key ranges (CPU + GPU ranges per key)
	snapshot->instances_ptr = tfx_web__ptr_u32(frame.instances);
	snapshot->instance_count = frame.instance_count;
	snapshot->needed_instance_capacity = frame.has_gpu_particles
		? frame.gpu_particles.gpu_instance_start + frame.gpu_particles.gpu_instance_count
		: frame.instance_count;

	uint32_t total_ranges = 0;
	for (uint32_t layer = 0; layer != frame.library_layer_count; ++layer) {
		tfx_web.layer_key_offsets[layer] = total_ranges;
		uint32_t layer_range_count = 0;
		tfx_ResetInstanceBufferLoopIndex(stage_slot->stage);
		tfx_instance_key_range_t range;
		while (tfx_GetNextInstanceKeyRange(stage_slot->stage, layer, &range)) {
			if (!tfx_web__ensure_key_ranges(total_ranges + 1)) {
				break;
			}
			tfx_web_key_range_t *dst = &tfx_web.key_ranges[total_ranges++];
			dst->sort_key = range.sort_key;
			dst->cpu_start = range.instance_start;
			dst->cpu_count = range.instance_count;
			dst->gpu_start = range.gpu_instance_start;
			dst->gpu_count = range.gpu_instance_count;
			layer_range_count++;
		}
		tfx_web.layer_key_counts[layer] = layer_range_count;
	}
	snapshot->key_ranges_ptr = tfx_web__ptr_u32(tfx_web.key_ranges);
	snapshot->key_range_count = total_ranges;
	snapshot->layer_key_offset_ptr = tfx_web__ptr_u32(tfx_web.layer_key_offsets);
	snapshot->layer_key_count_ptr = tfx_web__ptr_u32(tfx_web.layer_key_counts);

	//GPU simulated particles
	if (frame.has_gpu_particles) {
		const tfx_gpu_particle_frame_t *gpu = &frame.gpu_particles;
		if (gpu->upload_bytes > tfx_web.gpu_upload_staging_capacity) {
			size_t capacity = gpu->upload_bytes + gpu->upload_bytes / 2 + 256;
			void *grown = realloc(tfx_web.gpu_upload_staging, capacity);
			if (grown) {
				tfx_web.gpu_upload_staging = grown;
				tfx_web.gpu_upload_staging_capacity = capacity;
			}
		}
		if (gpu->dispatch_count > tfx_web.gpu_dispatch_slot_counts_capacity) {
			uint32_t capacity = gpu->dispatch_count + gpu->dispatch_count / 2 + 16;
			uint32_t *grown_counts = (uint32_t *)realloc(tfx_web.gpu_dispatch_slot_counts, sizeof(uint32_t) * capacity);
			uint32_t *grown_keys = (uint32_t *)realloc(tfx_web.gpu_dispatch_keys, sizeof(uint32_t) * capacity);
			if (grown_counts) {
				tfx_web.gpu_dispatch_slot_counts = grown_counts;
			}
			if (grown_keys) {
				tfx_web.gpu_dispatch_keys = grown_keys;
			}
			if (grown_counts && grown_keys) {
				tfx_web.gpu_dispatch_slot_counts_capacity = capacity;
			}
		}
		if (tfx_web.gpu_upload_staging && tfx_web.gpu_upload_staging_capacity >= gpu->upload_bytes
			&& tfx_web.gpu_dispatch_slot_counts && tfx_web.gpu_dispatch_keys
			&& tfx_web.gpu_dispatch_slot_counts_capacity >= gpu->dispatch_count) {
			tfx_CopyGPUParticleUpload(gpu, tfx_web.gpu_upload_staging);
			for (uint32_t index = 0; index != gpu->dispatch_count; ++index) {
				tfx_web.gpu_dispatch_slot_counts[index] = gpu->dispatches[index].slot_count;
				tfx_web.gpu_dispatch_keys[index] = gpu->dispatches[index].key;
			}
			memset(&tfx_web.gpu_push_constants, 0, sizeof(tfx_gpu_particle_push_t));
			tfx_web.gpu_push_constants.cold_base = frame.gpu_pool_sizes.cold_base;
			tfx_web.gpu_push_constants.noise_base = frame.gpu_pool_sizes.noise_base;
			tfx_web.gpu_push_constants.tick_base = gpu->tick_base;
			tfx_web.gpu_push_constants.spawn_base = gpu->spawn_base;
			tfx_web.gpu_push_constants.location_base = gpu->location_base;

			snapshot->has_gpu_particles = 1;
			snapshot->gpu_pool_bytes = (uint32_t)frame.gpu_pool_sizes.pool_bytes;
			snapshot->gpu_upload_ptr = tfx_web__ptr_u32(tfx_web.gpu_upload_staging);
			snapshot->gpu_upload_bytes = (uint32_t)gpu->upload_bytes;
			snapshot->gpu_push_constants_ptr = tfx_web__ptr_u32(&tfx_web.gpu_push_constants);
			snapshot->gpu_dispatch_slot_counts_ptr = tfx_web__ptr_u32(tfx_web.gpu_dispatch_slot_counts);
			snapshot->gpu_dispatch_keys_ptr = tfx_web__ptr_u32(tfx_web.gpu_dispatch_keys);
			snapshot->gpu_dispatch_count = gpu->dispatch_count;
		}
	}

	//Live ribbons and trails
	if (frame.ribbons.stage) {
		uint32_t bucket_count = 0;
		tfx_ribbon_dispatch_t dispatch = tfx_CreateRibbonBatchDispatch(&frame.ribbons.stage_offsets);
		while (tfx_NextRibbonDispatch(frame.ribbons.stage, &dispatch)) {
			if (!tfx_web__ensure_ribbon_buckets(&tfx_web.live_ribbon_buckets, &tfx_web.live_ribbon_buckets_capacity, bucket_count + 1)) {
				break;
			}
			tfx_web_ribbon_bucket_t *bucket = &tfx_web.live_ribbon_buckets[bucket_count++];
			bucket->layer = dispatch.layer;
			bucket->sort_key = dispatch.sort_key;
			bucket->index_offset = dispatch.index_offset;
			bucket->index_count = dispatch.index_count;
			bucket->total_segments = dispatch.total_segments;
			bucket->flags = dispatch.flags;
			memcpy(bucket->globals_bytes, tfx_GetRibbonDispatchGlobals(&dispatch), sizeof(tfx_ribbon_bucket_globals_t));
		}
		snapshot->has_ribbons = bucket_count > 0 ? 1u : 0u;
		snapshot->ribbon_segments_ptr = tfx_web__ptr_u32(frame.ribbons.segments);
		snapshot->ribbon_segments_bytes = (uint32_t)frame.ribbons.sizes.segment_buffer_size_in_bytes;
		snapshot->ribbon_instances_ptr = tfx_web__ptr_u32(frame.ribbons.ribbons);
		snapshot->ribbon_instances_bytes = (uint32_t)frame.ribbons.sizes.ribbon_buffer_size_in_bytes;
		snapshot->ribbon_emitters_ptr = tfx_web__ptr_u32(frame.ribbons.emitters);
		snapshot->ribbon_emitters_bytes = (uint32_t)frame.ribbons.sizes.emitter_buffer_size_in_bytes;
		snapshot->ribbon_vertex_bytes = (uint32_t)frame.ribbons.sizes.vertex_buffer_size_in_bytes;
		snapshot->ribbon_index_bytes = (uint32_t)frame.ribbons.sizes.index_buffer_size_in_bytes;
		snapshot->ribbon_buckets_ptr = tfx_web__ptr_u32(tfx_web.live_ribbon_buckets);
		snapshot->ribbon_bucket_count = bucket_count;
	}

	return tfx_web__ptr_u32(snapshot);
}

//--- Baked_Sprite_Data

TFX_WEB_EXPORT uint32_t tfx_web_LoadBakedDataFromMemory(uint32_t data_ptr, uint32_t size, uint32_t max_instances, uint32_t atlas_layer_size, uint32_t out_atlas_ptr) {
	if (!tfx_web.initialised || !data_ptr || size == 0) {
		return 0;
	}
	uint32_t free_index = TFX_WEB_MAX_BAKED_MANAGERS;
	for (uint32_t index = 0; index != TFX_WEB_MAX_BAKED_MANAGERS; ++index) {
		if (!tfx_web.baked_managers[index].active) {
			free_index = index;
			break;
		}
	}
	if (free_index == TFX_WEB_MAX_BAKED_MANAGERS) {
		return 0;
	}
	tfx_web_baked_slot_t *slot = &tfx_web.baked_managers[free_index];
	memset(slot, 0, sizeof(tfx_web_baked_slot_t));
	slot->manager = tfx_CreateAnimationManager(max_instances ? max_instances : 256, 0);
	if (!slot->manager) {
		return 0;
	}
	tfxErrorFlags errors = tfx_LoadSpriteDataFromMemory((const void *)(uintptr_t)data_ptr, size, slot->manager, tfx_impl_ShapeLoader, &slot->shapes);
	if (errors != 0) {
		tfx_FreeAnimationManager(slot->manager);
		tfx_impl_FreeShapes(&slot->shapes);
		memset(slot, 0, sizeof(tfx_web_baked_slot_t));
		return 0;
	}
	if (slot->shapes.count > 0) {
		if (!tfx_impl_BuildShapeAtlas(&slot->shapes, &slot->atlas, 0, atlas_layer_size)) {
			tfx_FreeAnimationManager(slot->manager);
			tfx_impl_FreeShapes(&slot->shapes);
			memset(slot, 0, sizeof(tfx_web_baked_slot_t));
			return 0;
		}
		uint32_t allocated_first = tfx_web__allocate_atlas_layers(slot->atlas.layer_count);
		if (allocated_first == 0xFFFFFFFFu) {
			tfx_FreeAnimationManager(slot->manager);
			tfx_impl_FreeAtlasPixels(&slot->atlas);
			tfx_impl_FreeShapes(&slot->shapes);
			memset(slot, 0, sizeof(tfx_web_baked_slot_t));
			return 0;
		}
		tfx_web__rebase_shapes_atlas_layer(&slot->shapes, &slot->atlas, allocated_first);
	}
	slot->baked_shapes = tfx_CreateGPUShapesList();
	tfx_BuildAnimationManagerGPUShapeData(slot->manager, slot->baked_shapes, tfx_impl_GetUV);

	if (tfx_AnimationManagerHasRibbons(slot->manager)) {
		slot->emitters_bytes = (uint32_t)tfx_GetAnimationRibbonEmittersSizeInBytes(slot->manager);
		slot->emitters_staging = malloc(slot->emitters_bytes ? slot->emitters_bytes : 16);
		if (!slot->emitters_staging) {
			tfx_FreeGPUShapesList(slot->baked_shapes);
			tfx_web__free_atlas_layers(slot->atlas.first_layer, slot->atlas.layer_count);
			tfx_FreeAnimationManager(slot->manager);
			tfx_impl_FreeAtlasPixels(&slot->atlas);
			tfx_impl_FreeShapes(&slot->shapes);
			memset(slot, 0, sizeof(tfx_web_baked_slot_t));
			return 0;
		}
		if (slot->emitters_bytes > 0) {
			tfx_CopyAnimationRibbonEmitters(slot->manager, slot->emitters_staging);
		}
	}
	slot->active = true;
	tfx_web__ensure_trail_white_shape(0, NULL);
	tfx_UpdateGlobalGPUData();

	if (out_atlas_ptr) {
		tfx_web_atlas_upload_t *upload = (tfx_web_atlas_upload_t *)(uintptr_t)out_atlas_ptr;
		upload->pixels_ptr = tfx_web__ptr_u32(slot->atlas.pixels);
		upload->layer_size = slot->atlas.layer_size;
		upload->first_layer = slot->atlas.first_layer;
		upload->layer_count = slot->atlas.layer_count;
		upload->handle_id = free_index + 1;
	}
	return free_index + 1;
}

TFX_WEB_EXPORT void tfx_web_FreeBakedAtlasPixels(uint32_t baked_id) {
	tfx_web_baked_slot_t *slot = tfx_web__get_baked_slot(baked_id);
	if (slot) {
		tfx_impl_FreeAtlasPixels(&slot->atlas);
	}
}

TFX_WEB_EXPORT uint32_t tfx_web_GetBakedStaticInfoPointer(uint32_t baked_id) {
	tfx_web_baked_static_t *info = &tfx_web.baked_static;
	memset(info, 0, sizeof(tfx_web_baked_static_t));
	tfx_web_baked_slot_t *slot = tfx_web__get_baked_slot(baked_id);
	if (!slot) {
		return tfx_web__ptr_u32(info);
	}
	tfxU32 ramp_count = tfx_GetAnimationColorRampBitmapCount(slot->manager);
	info->ramp_count = ramp_count;
	if (ramp_count > 0) {
		tfx_bitmap_t *first = tfx_GetAnimationColorRampBitmap(slot->manager, 0);
		info->ramp_width = (uint32_t)tfx_GetBitmapWidth(first);
		info->ramp_height = (uint32_t)tfx_GetBitmapHeight(first);
		info->ramp_bytes_per_pixel = (info->ramp_width && info->ramp_height)
			? (uint32_t)(tfx_GetBitmapSize(first) / ((size_t)info->ramp_width * info->ramp_height))
			: 8;
	}
	info->image_data_ptr = tfx_web__ptr_u32(tfx_GetGPUShapesArray(slot->baked_shapes));
	info->image_data_bytes = (uint32_t)(sizeof(tfx_gpu_image_data_t) * tfx_GetGPUShapesCount(slot->baked_shapes));
	info->emitter_properties_ptr = tfx_web__ptr_u32(tfx_GetAnimationEmitterPropertiesBufferPointer(slot->manager));
	info->emitter_properties_bytes = (uint32_t)tfx_GetAnimationEmitterPropertySizeInBytes(slot->manager);
	info->sprites_ptr = tfx_web__ptr_u32(tfx_GetSpriteDataBufferPointer(slot->manager));
	info->sprites_bytes = (uint32_t)tfx_GetSpriteDataSizeInBytes(slot->manager);
	if (tfx_AnimationManagerHasRibbons(slot->manager)) {
		info->has_ribbons = 1;
		info->ribbon_graph_lookups_ptr = tfx_web__ptr_u32(tfx_GetAnimationRibbonGraphLookupsBufferPointer(slot->manager));
		info->ribbon_graph_lookups_bytes = (uint32_t)tfx_GetAnimationRibbonGraphLookupsSizeInBytes(slot->manager);
		info->ribbon_data_ptr = tfx_web__ptr_u32(tfx_GetAnimationRibbonDataBufferPointer(slot->manager));
		info->ribbon_data_bytes = (uint32_t)tfx_GetAnimationRibbonDataSizeInBytes(slot->manager);
		info->ribbon_properties_ptr = tfx_web__ptr_u32(tfx_GetAnimationRibbonPropertiesBufferPointer(slot->manager));
		info->ribbon_properties_bytes = (uint32_t)tfx_GetAnimationRibbonPropertySizeInBytes(slot->manager);
		info->ribbon_segments_ptr = tfx_web__ptr_u32(tfx_GetAnimationRibbonSegmentsBufferPointer(slot->manager));
		info->ribbon_segments_bytes = (uint32_t)tfx_GetAnimationRibbonSegmentsSizeInBytes(slot->manager);
		info->ribbon_emitters_ptr = tfx_web__ptr_u32(slot->emitters_staging);
		info->ribbon_emitters_bytes = slot->emitters_bytes;
	}
	return tfx_web__ptr_u32(info);
}

TFX_WEB_EXPORT uint32_t tfx_web_GetBakedColorRampDataPointer(uint32_t baked_id, uint32_t index) {
	tfx_web_baked_slot_t *slot = tfx_web__get_baked_slot(baked_id);
	if (!slot || index >= tfx_GetAnimationColorRampBitmapCount(slot->manager)) {
		return 0;
	}
	tfx_bitmap_t *bitmap = tfx_GetAnimationColorRampBitmap(slot->manager, index);
	return bitmap ? tfx_web__ptr_u32(tfx_GetBitmapData(bitmap)) : 0;
}

TFX_WEB_EXPORT uint32_t tfx_web_GetAnimationCount(uint32_t baked_id) {
	tfx_web_baked_slot_t *slot = tfx_web__get_baked_slot(baked_id);
	return slot ? tfx_GetAnimationCount(slot->manager) : 0;
}

TFX_WEB_EXPORT uint32_t tfx_web_GetAnimationNamePointer(uint32_t baked_id, uint32_t index) {
	tfx_web_baked_slot_t *slot = tfx_web__get_baked_slot(baked_id);
	return slot ? tfx_web__ptr_u32(tfx_GetAnimationName(slot->manager, index)) : 0;
}

TFX_WEB_EXPORT uint32_t tfx_web_AddAnimationInstance(uint32_t baked_id, const char *name, uint32_t start_frame) {
	tfx_web_baked_slot_t *slot = tfx_web__get_baked_slot(baked_id);
	if (!slot || !name) {
		return 0;
	}
	tfxAnimationID animation_id = tfx_AddAnimationInstance(slot->manager, name, start_frame);
	return tfx_AnimationIDIsValid(animation_id) ? animation_id : 0;
}

TFX_WEB_EXPORT void tfx_web_SetAnimationPosition(uint32_t baked_id, uint32_t animation_id, float x, float y, float z) {
	tfx_web_baked_slot_t *slot = tfx_web__get_baked_slot(baked_id);
	if (slot && animation_id) {
		const float position[3] = { x, y, z };
		tfx_SetAnimationPosition(slot->manager, animation_id, position);
	}
}

TFX_WEB_EXPORT void tfx_web_SetAnimationScale(uint32_t baked_id, uint32_t animation_id, float scale) {
	tfx_web_baked_slot_t *slot = tfx_web__get_baked_slot(baked_id);
	if (slot && animation_id) {
		tfx_SetAnimationScale(slot->manager, animation_id, scale);
	}
}

TFX_WEB_EXPORT void tfx_web_SoftExpireAnimation(uint32_t baked_id, uint32_t animation_id) {
	tfx_web_baked_slot_t *slot = tfx_web__get_baked_slot(baked_id);
	if (slot && animation_id) {
		tfx_SoftExpireAnimation(slot->manager, animation_id);
	}
}

TFX_WEB_EXPORT void tfx_web_SkipAnimationWarmup(uint32_t baked_id, uint32_t animation_id) {
	tfx_web_baked_slot_t *slot = tfx_web__get_baked_slot(baked_id);
	if (slot && animation_id) {
		tfx_SkipAnimationWarmup(slot->manager, animation_id);
	}
}

TFX_WEB_EXPORT void tfx_web_RemoveAnimationInstance(uint32_t baked_id, uint32_t animation_id) {
	tfx_web_baked_slot_t *slot = tfx_web__get_baked_slot(baked_id);
	if (slot && animation_id) {
		tfx_RemoveAnimationInstance(slot->manager, animation_id);
	}
}

TFX_WEB_EXPORT uint32_t tfx_web_IsAnimationActive(uint32_t baked_id, uint32_t animation_id) {
	tfx_web_baked_slot_t *slot = tfx_web__get_baked_slot(baked_id);
	return (slot && animation_id && tfx_IsAnimationActive(slot->manager, animation_id)) ? 1u : 0u;
}

TFX_WEB_EXPORT void tfx_web_UpdateAnimationManager(uint32_t baked_id, float elapsed_milliseconds) {
	tfx_web_baked_slot_t *slot = tfx_web__get_baked_slot(baked_id);
	if (slot) {
		tfx_UpdateAnimationManager(slot->manager, elapsed_milliseconds);
	}
}

TFX_WEB_EXPORT uint32_t tfx_web_GatherBakedFrame(uint32_t baked_id) {
	tfx_web_baked_snapshot_t *snapshot = &tfx_web.baked_snapshot;
	memset(snapshot, 0, sizeof(tfx_web_baked_snapshot_t));
	tfx_web_baked_slot_t *slot = tfx_web__get_baked_slot(baked_id);
	if (!slot) {
		return tfx_web__ptr_u32(snapshot);
	}
	tfx_impl_baked_frame_t baked;
	tfx_impl_GatherBakedFrame(slot->manager, &baked);
	snapshot->sprite_count = baked.sprite_count;
	snapshot->animation_instance_count = baked.animation_instance_count;
	snapshot->animated_shapes = baked.animated_shapes ? 1u : 0u;
	snapshot->offsets_ptr = tfx_web__ptr_u32(baked.offsets);
	snapshot->offsets_bytes = (uint32_t)baked.offsets_bytes;
	snapshot->animation_instances_ptr = tfx_web__ptr_u32(baked.animation_instances);
	snapshot->animation_instances_bytes = (uint32_t)baked.animation_instances_bytes;

	memset(&tfx_web.sprite_data_push, 0, sizeof(tfx_sprite_data_push_t));
	tfx_web.sprite_data_push.animation_instances_total = baked.animation_instance_count;
	tfx_web.sprite_data_push.billboards_total = baked.sprite_count;
	tfx_web.sprite_data_push.animated_shapes = baked.animated_shapes ? 1u : 0u;
	snapshot->sprite_push_ptr = tfx_web__ptr_u32(&tfx_web.sprite_data_push);

	if (baked.ribbon_count > 0 && tfx_AnimationManagerHasRibbons(slot->manager)) {
		tfx_ribbon_batch_sizes_t sizes = tfx_GetAnimationRibbonBufferSizes(slot->manager, sizeof(tfx_ribbon_vertex_t));
		memset(&tfx_web.ribbon_data_push, 0, sizeof(tfx_ribbon_data_push_t));
		tfx_web.ribbon_data_push.animation_instances_total = baked.animation_instance_count;
		tfx_web.ribbon_data_push.ribbons_total = baked.ribbon_count;

		uint32_t bucket_count = 0;
		tfx_ribbon_dispatch_t dispatch = tfx_CreateAnimationRibbonDispatch();
		while (tfx_NextAnimationRibbonDispatch(slot->manager, &dispatch)) {
			if (!tfx_web__ensure_ribbon_buckets(&tfx_web.baked_ribbon_buckets, &tfx_web.baked_ribbon_buckets_capacity, bucket_count + 1)) {
				break;
			}
			tfx_web_ribbon_bucket_t *bucket = &tfx_web.baked_ribbon_buckets[bucket_count++];
			bucket->layer = dispatch.layer;
			bucket->sort_key = dispatch.sort_key;
			bucket->index_offset = dispatch.index_offset;
			bucket->index_count = dispatch.index_count;
			bucket->total_segments = dispatch.total_segments;
			bucket->flags = dispatch.flags;
			memcpy(bucket->globals_bytes, tfx_GetRibbonDispatchGlobals(&dispatch), sizeof(tfx_ribbon_bucket_globals_t));
		}

		snapshot->ribbon_count = baked.ribbon_count;
		snapshot->ribbon_offsets_ptr = tfx_web__ptr_u32(baked.ribbon_offsets);
		snapshot->ribbon_offsets_bytes = (uint32_t)baked.ribbon_offsets_bytes;
		snapshot->ribbon_push_ptr = tfx_web__ptr_u32(&tfx_web.ribbon_data_push);
		snapshot->ribbon_vertex_bytes = (uint32_t)sizes.vertex_buffer_size_in_bytes;
		snapshot->ribbon_index_bytes = (uint32_t)sizes.index_buffer_size_in_bytes;
		snapshot->ribbon_buckets_ptr = tfx_web__ptr_u32(tfx_web.baked_ribbon_buckets);
		snapshot->ribbon_bucket_count = bucket_count;
	}

	return tfx_web__ptr_u32(snapshot);
}

TFX_WEB_EXPORT void tfx_web_FreeBakedManager(uint32_t baked_id) {
	tfx_web_baked_slot_t *slot = tfx_web__get_baked_slot(baked_id);
	if (!slot) {
		return;
	}
	if (tfx_web.trail_white_baked_id == baked_id) {
		tfx_impl_ClearTrailWhiteShape();
		tfx_web.trail_white_baked_id = 0;
	}
	if (slot->baked_shapes) {
		tfx_FreeGPUShapesList(slot->baked_shapes);
	}
	tfx_web__free_atlas_layers(slot->atlas.first_layer, slot->atlas.layer_count);
	tfx_FreeAnimationManager(slot->manager);
	tfx_impl_FreeAtlasPixels(&slot->atlas);
	tfx_impl_FreeShapes(&slot->shapes);
	free(slot->emitters_staging);
	memset(slot, 0, sizeof(tfx_web_baked_slot_t));
	tfx_web__ensure_trail_white_shape(0, NULL);
	tfx_UpdateGlobalGPUData();
}
