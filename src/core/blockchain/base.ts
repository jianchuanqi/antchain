import { ApiResponse } from 'src/deps.ts';


/**
 * Default headers for API requests
 */
export const defaultHeaders = {
  'Content-Type': 'application/json',
  'Accept': 'application/json'
};

/**
 * Generate a UUID
 * @returns A UUID string
 */
export function generateUUID(): string {
  return crypto.randomUUID();
}

// Keep the public arguments for callers, but log only known HTTP metadata.
export function logRequest(_url: string, method: string, _headers: Record<string, string>, _body?: any): void {
  const known = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|CONNECT|TRACE)$/i.test(method);
  console.debug(`🚀 Request: ${known ? method : 'OTHER'}`);
}

export function logResponse(status: number, _body: any): void {
  console.debug(`📬 Response: ${status}`);
}

/**
 * Send a request to the blockchain API
 * @param url API endpoint URL
 * @param method HTTP method
 * @param headers Request headers
 * @param body Request body
 * @returns Response data
 */
export async function sendRequest(
  url: string,
  method: string = 'GET',
  headers: Record<string, string> = defaultHeaders,
  body?: any
): Promise<Response> {
  const options: RequestInit = {
    signal: AbortSignal.timeout(30_000),
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  };

  logRequest(url, method, headers, body);
  
  const response = await fetch(url, options);
  return response;
}

/**
 * Parse API response
 * @param response Fetch Response object
 * @returns Parsed API response
 */
export async function parseResponse(response: Response): Promise<ApiResponse> {
  const contentType = response.headers.get('content-type') || '';
  
  if (contentType.includes('application/json')) {
    const data = await response.json();
    logResponse(response.status, data);
    return data;
  } else {
    const text = await response.text();
    logResponse(response.status, text);
    return {
      success: response.ok,
      message: text,
      code: response.ok ? 'SUCCESS' : 'ERROR'
    };
  }
} 