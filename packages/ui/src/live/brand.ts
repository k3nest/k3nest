import type {Brand} from 'shared/brand'
import {api} from '../api/http'

/**
 * Give this k3nest another name and mark
 */
export const setBrand = (brand: Brand): Promise<Brand> => api<Brand>('/api/brand', {method: 'PUT', body: brand})
