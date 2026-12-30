import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { AuctionSettingsComponent } from './auction-settings.component';

describe('AuctionSettingsComponent', () => {
  let component: AuctionSettingsComponent;
  let fixture: ComponentFixture<AuctionSettingsComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AuctionSettingsComponent],
      providers: [provideRouter([])]
    })
    .compileComponents();

    fixture = TestBed.createComponent(AuctionSettingsComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('limits the organizer contact number to 10 characters', () => {
    const contact = component.form.controls.organizerContact;

    contact.setValue('1234567890');
    expect(contact.valid).toBeTrue();

    contact.setValue('12345678901');
    expect(contact.hasError('maxlength')).toBeTrue();
  });
});
