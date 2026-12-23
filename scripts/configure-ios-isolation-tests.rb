# Adds a test bundle that runs inside the app. It is never part of the shipped project.
require 'xcodeproj'
project = Xcodeproj::Project.open('ios/App/App.xcodeproj')
app = project.targets.find { |t| t.name == 'App' } or abort 'App target missing'
test = project.new_target(:unit_test_bundle, 'SongsealIsolationTests', :ios, '16.0')
test.add_dependency(app)
test.build_configurations.each do |config|
  config.build_settings['PRODUCT_BUNDLE_IDENTIFIER'] = 'app.songseal.mobile.isolationtests'
  config.build_settings['GENERATE_INFOPLIST_FILE'] = 'YES'
  config.build_settings['SWIFT_VERSION'] = '5.0'
  config.build_settings['PRODUCT_NAME'] = 'SongsealIsolationTests'
  config.build_settings['TEST_HOST'] = '$(BUILT_PRODUCTS_DIR)/App.app/App'
  config.build_settings['BUNDLE_LOADER'] = '$(TEST_HOST)'
end
group = project.main_group.new_group('IsolationTests')
test.source_build_phase.add_file_reference(group.new_file('../../scripts/SongsealIsolationTests.swift'))
project.save
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(app)
scheme.add_build_target(test, false)
scheme.add_test_target(test)
scheme.set_launch_target(app)
scheme.save_as(project.path, 'SongsealIsolation', true)
