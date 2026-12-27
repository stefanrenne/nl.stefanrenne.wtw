import Homey from 'homey';

export default class WtwApp extends Homey.App {
  async onInit() {
    this.registerWidgetSettings();
    this.log('Brink Renovent eBUS app initialized');
  }

  /** The Ventilation widget's device picker: the units whose name matches the query. */
  private registerWidgetSettings() {
    this.homey.dashboards.getWidget('renovent')
      .registerSettingAutocompleteListener('device', async (query: string) => {
        const search = query.trim().toLowerCase();
        return this.homey.drivers.getDriver('renovent-excellent').getDevices()
          .map((device) => ({ name: device.getName(), id: String(device.getData().id) }))
          .filter((option) => option.name.toLowerCase().includes(search))
          .sort((a, b) => a.name.localeCompare(b.name));
      });
  }
}
