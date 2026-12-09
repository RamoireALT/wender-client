#pragma once
#include <windows.h>
#include <d3d12.h>
#include <d3dcommon.h>
#ifndef PFN_D3D12_SERIALIZE_ROOT_SIGNATURE
typedef HRESULT(WINAPI* PFN_D3D12_SERIALIZE_ROOT_SIGNATURE)(const D3D12_ROOT_SIGNATURE_DESC*, D3D_ROOT_SIGNATURE_VERSION, ID3DBlob**, ID3DBlob**);
#endif
