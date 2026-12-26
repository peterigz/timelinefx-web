cmake_minimum_required(VERSION 3.16)
project(TimelineFXWebWasm C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

set(TFX_LIBRARY_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../TimelineFXLib" CACHE PATH "Path to TimelineFXLib")
set(TFX_IMPL_DIR "${TFX_LIBRARY_DIR}/implementations")

add_executable(timelinefx_wasm
	${CMAKE_CURRENT_SOURCE_DIR}/tfx_web_bridge.cpp
	${CMAKE_CURRENT_SOURCE_DIR}/tfx_web_bridge.h
	${TFX_LIBRARY_DIR}/timelinefx.cpp
	${TFX_LIBRARY_DIR}/timelinefx.h
	${TFX_IMPL_DIR}/tfx_impl_common.cpp
	${TFX_IMPL_DIR}/tfx_impl_common.h
	${TFX_IMPL_DIR}/third_party/zstddeclib.c
)

target_include_directories(timelinefx_wasm PRIVATE
	${CMAKE_CURRENT_SOURCE_DIR}
	${TFX_LIBRARY_DIR}
	${TFX_IMPL_DIR}
)

target_compile_definitions(timelinefx_wasm PRIVATE
	TFX_IMPL_KTX2_ZSTD
)

if (EMSCRIPTEN)
	target_compile_options(timelinefx_wasm PRIVATE
		-msimd128
		-msse4.1
		-O3
	)
	target_link_options(timelinefx_wasm PRIVATE
		-O3
		-sMODULARIZE=1
		-sEXPORT_ES6=1
		-sEXPORT_NAME=createTimelineFXModule
		-sALLOW_MEMORY_GROWTH=1
		-sINITIAL_MEMORY=33554432
		-sSTACK_SIZE=1048576
		-sFILESYSTEM=0
		-sENVIRONMENT=web,node
		-sNO_EXIT_RUNTIME=1
		"-sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAPU32,HEAPF32,UTF8ToString,stringToUTF8,lengthBytesUTF8"
	)
	set_target_properties(timelinefx_wasm PROPERTIES SUFFIX ".js")
endif()
