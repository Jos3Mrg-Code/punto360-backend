import { Controller, Post, Body, HttpCode } from '@nestjs/common';
import { QzSignService } from './qz-sign.service';
import { Public } from '../auth/decorators/public.decorator';

@Controller('qz')
export class QzSignController {
  constructor(private readonly qzSignService: QzSignService) {}

  // Requiere sesion: una firma publica permitiria a otros sitios usar QZ Tray
  // en nombre de PUNTO 360 sin que el usuario vea ningun aviso.
  @Post('sign')
  @HttpCode(200)
  sign(@Body('request') request: string): { signature: string } {
    return { signature: this.qzSignService.sign(request) };
  }

  @Public()
  @Post('certificate')
  @HttpCode(200)
  certificate(): { certificate: string } {
    return { certificate: this.qzSignService.getCertificate() };
  }
}
