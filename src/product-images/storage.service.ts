import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';

/**
 * Cliente minimo de Supabase Storage (API REST), sin SDK.
 * Las fotos viven en un bucket publico: la URL se puede usar directo en <img>
 * y en el catalogo PDF sin firmar nada.
 *
 * Requiere SUPABASE_URL y SUPABASE_SERVICE_KEY (llave secreta / service_role). La llave de servicio solo
 * vive en el backend: el navegador nunca habla con Storage directamente.
 */
@Injectable()
export class StorageService {
    private readonly logger = new Logger(StorageService.name);
    private readonly bucket = process.env.SUPABASE_STORAGE_BUCKET || 'product-images';
    private bucketReady = false;

    private get baseUrl() {
        return (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
    }

    private get key() {
        return process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
    }

    private headers(extra: Record<string, string> = {}): Record<string, string> {
        // Las llaves nuevas de Supabase (sb_secret_...) no son JWT: van solo en `apikey`
        // y el gateway las traduce. Las llaves antiguas (JWT service_role) van en ambos.
        const h: Record<string, string> = { apikey: this.key, ...extra };
        if (!this.key.startsWith('sb_')) h.Authorization = `Bearer ${this.key}`;
        return h;
    }

    private assertConfigured() {
        if (!this.baseUrl || !this.key) {
            throw new ServiceUnavailableException(
                'El almacenamiento de imagenes no esta configurado (faltan SUPABASE_URL / SUPABASE_SERVICE_KEY).',
            );
        }
    }

    /** Crea el bucket publico la primera vez; si ya existe, Supabase responde error y se ignora. */
    private async ensureBucket() {
        if (this.bucketReady) return;
        const res = await fetch(`${this.baseUrl}/storage/v1/bucket`, {
            method: 'POST',
            headers: this.headers({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({
                id: this.bucket,
                name: this.bucket,
                public: true,
                file_size_limit: 2 * 1024 * 1024,
                allowed_mime_types: ['image/webp', 'image/jpeg', 'image/png'],
            }),
        });
        if (!res.ok && res.status !== 409) {
            const body = await res.text();
            // "already exists" llega como 400 en algunas versiones de Storage
            if (!/exist/i.test(body)) {
                this.logger.error(`No se pudo crear el bucket ${this.bucket}: ${res.status} ${body}`);
                throw new ServiceUnavailableException('No se pudo preparar el almacenamiento de imagenes');
            }
        }
        this.bucketReady = true;
    }

    publicUrl(path: string) {
        return `${this.baseUrl}/storage/v1/object/public/${this.bucket}/${path}`;
    }

    async upload(path: string, data: Buffer, contentType: string) {
        this.assertConfigured();
        await this.ensureBucket();
        const res = await fetch(`${this.baseUrl}/storage/v1/object/${this.bucket}/${path}`, {
            method: 'POST',
            headers: this.headers({ 'Content-Type': contentType, 'x-upsert': 'true', 'cache-control': 'max-age=31536000' }),
            body: new Uint8Array(data),
        });
        if (!res.ok) {
            this.logger.error(`Fallo subiendo ${path}: ${res.status} ${await res.text()}`);
            throw new ServiceUnavailableException('No se pudo guardar la imagen');
        }
        return this.publicUrl(path);
    }

    /** Borrado de mejor esfuerzo: si falla, el registro ya no existe y solo queda un archivo huerfano. */
    async remove(paths: string[]) {
        if (!paths.length || !this.baseUrl || !this.key) return;
        try {
            const res = await fetch(`${this.baseUrl}/storage/v1/object/${this.bucket}`, {
                method: 'DELETE',
                headers: this.headers({ 'Content-Type': 'application/json' }),
                body: JSON.stringify({ prefixes: paths }),
            });
            if (!res.ok) this.logger.warn(`No se pudieron borrar ${paths.join(', ')}: ${res.status}`);
        } catch (e: any) {
            this.logger.warn(`Error borrando imagenes: ${e?.message}`);
        }
    }
}
