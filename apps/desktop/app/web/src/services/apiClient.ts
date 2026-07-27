import axios, { type AxiosInstance, type AxiosError } from 'axios';

// ─── Custom Error Class ─────────────────────────────────
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const createApiError = (error: AxiosError): ApiError => {
  if (error.response) {
    const { status, statusText, data } = error.response;
    const message = (data as { message?: string })?.message || statusText || 'Request failed';
    return new ApiError(message, status, (data as { code?: string })?.code);
  }
  return new ApiError(error.message || 'Network error', 0, 'NETWORK_ERROR');
};

// ─── Axios Instance (singleton) ──────────────────────────
let clientInstance: AxiosInstance | null = null;

const getClient = (): AxiosInstance => {
  if (!clientInstance) {
    clientInstance = axios.create({ timeout: 60000 });
    clientInstance.interceptors.response.use(
      (r) => r,
      (error: AxiosError) => {
        throw createApiError(error);
      },
    );
  }
  return clientInstance;
};

// ─── Public API ──────────────────────────────────────────
export const apiClient = {
  get: <T>(endpoint: string, params?: Record<string, unknown>): Promise<T> =>
    getClient()
      .get<T>(endpoint, { params })
      .then((res) => res.data),

  post: <T>(endpoint: string, data?: unknown): Promise<T> =>
    getClient()
      .post<T>(endpoint, data)
      .then((res) => res.data),

  raw: (): AxiosInstance => getClient(),
};
